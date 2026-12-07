/**
 * Characterization of the session query parsers, recorded on 0833f005, before their conversion to Effect Schema
 * (plan 148, packet C2). Each case (inputs in `session-query.characterization.test-fixture.ts`) is accepted with a digest of its exact
 * output (key order, `undefined` keys, holes and `-0` included) or refused with its thrown class and exact
 * message. The table must pass unchanged on the converted parsers: a changed line is a changed answer.
 */
import { describe, expect, test } from 'bun:test';
import { outcomesOf } from './parser-characterization.test-fixture';
import { sessionQueryCharacterizationCases } from './session-query.characterization.test-fixture';

// recorded on 0833f005, 2026-12-07
const SESSION_QUERY_OUTCOMES: Readonly<Record<string, string>> = {
  'parseSessionQueryRequest | the full request': 'accepted ed5b61286804c5e8827963ca',
  'parseSessionQueryRequest | the plain request': 'accepted 98934d0a0351ec8b380cd46b',
  'parseSessionQueryRequest | without origin': 'accepted 98934d0a0351ec8b380cd46b',
  'parseSessionQueryRequest | keys in another order': 'accepted 98934d0a0351ec8b380cd46b',
  'parseSessionQueryRequest | field filters in another order': 'accepted 57fc60eecfa2f3ca3c5d3e74',
  'parseSessionQueryRequest | an unknown field filter':
    'refused SessionQueryValidationError: Unknown session field filter: team',
  'parseSessionQueryRequest | an unknown field filter after a bad one':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | a padded field filter':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | a field filter at 512': 'accepted 9e27c12c1f45cd1054a2c6a1',
  'parseSessionQueryRequest | a field filter at 513':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | a field filter of astral characters at the UTF-16 bound':
    'accepted b1f163b2bbd70b4112349950',
  'parseSessionQueryRequest | a field filter of astral characters one unit over':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | harness with 100 entries': 'accepted c6fdb066526421db461715e0',
  'parseSessionQueryRequest | harness with 101 entries':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | harness with a blank entry':
    'refused SessionQueryValidationError: filters.harness contains an invalid string',
  'parseSessionQueryRequest | harness with an entry of 512 after trim': 'accepted dd3e0e480fc71f0ade43df16',
  'parseSessionQueryRequest | harness with an entry of 513':
    'refused SessionQueryValidationError: filters.harness contains an invalid string',
  'parseSessionQueryRequest | harness with a number':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | harness with a hole':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | machine sorted by code unit': 'accepted ee49f27e3eb5c90ab3cb1632',
  'parseSessionQueryRequest | an unknown origin':
    'refused SessionQueryValidationError: filters.origin contains an invalid origin',
  'parseSessionQueryRequest | origin duplicates': 'accepted 8d3f0987ad2487f90df6a2e3',
  'parseSessionQueryRequest | origin undefined':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | localTimeCell undefined':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | localTimeCell hour 23': 'accepted e92aa53987e57803503ad1d7',
  'parseSessionQueryRequest | localTimeCell hour 24':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | localTimeCell weekday 6': 'accepted a9b834473b2f363d76067530',
  'parseSessionQueryRequest | localTimeCell weekday 7':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | localTimeCell keys reversed': 'accepted 57ff7d7c4468e1befd29953f',
  'parseSessionQueryRequest | query at 512': 'accepted 28d0ee59c16a3c6cfaba4745',
  'parseSessionQueryRequest | query at 513':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  // recorded on 0df382d8 (the parsers of 0833f005), 2026-12-07, after review round 1
  'parseSessionQueryRequest | a query that lengthens when lower-cased': 'accepted cd46d86364596a70b1c57fba',
  'parseSessionQueryRequest | query of astral characters': 'accepted 4974180181af1caafe35bd6c',
  'parseSessionQueryRequest | pageSize 1': 'accepted 337ebbb32781c0b9a8b08262',
  'parseSessionQueryRequest | pageSize 200': 'accepted 04ec1f85c35c4a89d0e6fb35',
  'parseSessionQueryRequest | pageSize 201': 'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | pageSize as a string':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | range reversed':
    'refused SessionQueryValidationError: range.from must not be after range.to',
  'parseSessionQueryRequest | range equal': 'accepted 34ab0e2e3b7388fccc98d79b',
  'parseSessionQueryRequest | range with a non-canonical timestamp':
    'refused SessionQueryValidationError: range.from must be a canonical ISO timestamp',
  'parseSessionQueryRequest | range with a date only':
    'refused SessionQueryValidationError: range.to must be a canonical ISO timestamp',
  'parseSessionQueryRequest | range with an extended year': 'accepted d613e371961fc8a50797aa0e',
  'parseSessionQueryRequest | range keys reversed': 'accepted a37590347ba23a7ad8081386',
  'parseSessionQueryRequest | sort with every field': 'accepted dab3dc70495e0d365b404ff9',
  'parseSessionQueryRequest | sort with 26 entries':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | sort with a duplicate':
    'refused SessionQueryValidationError: sort contains duplicate field: date',
  'parseSessionQueryRequest | sort with an unknown field': 'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | sort keys reversed': 'accepted 98934d0a0351ec8b380cd46b',
  'parseSessionQueryRequest | sort with a hole': 'accepted abbc8acfdca3d406c123b523',
  'parseSessionQueryRequest | cursor at 4096': 'accepted 759c2439dba70c2d16b00ea7',
  'parseSessionQueryRequest | cursor at 4097':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | revision at 160': 'accepted abba8f3387516735a57a4ecc',
  'parseSessionQueryRequest | revision at 161':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | several faults: pageSize and filters':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | several faults: cursor, filters and sort':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | several faults: range and revision':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | several faults: revision and sort':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | a class instance': 'accepted 98934d0a0351ec8b380cd46b',
  'parseSessionQueryRequest | full request: (root) = null':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = undefined':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = true':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = 0':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = -0':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = -1':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = 1.5':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = NaN':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = Infinity':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = the empty string':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = "x"':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = " padded "':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = an empty array':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionQueryRequest | full request: (root) = an empty object':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionQueryRequest | full request: (root) + unknown key':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionQueryRequest | full request: (root) + own __proto__ key':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionQueryRequest | full request: cursor = undefined':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor = true':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor = 0':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor = -0':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor = -1':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor = 1.5':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor = NaN':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor = Infinity':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor = the empty string':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor = "x"': 'accepted c103326f8e8aeb32ed812d5b',
  'parseSessionQueryRequest | full request: cursor = " padded "': 'accepted 56b6bba846269e7ad013c26d',
  'parseSessionQueryRequest | full request: cursor = an empty array':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor = an empty object':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionQueryRequest | full request: cursor removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = undefined':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = true':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = 0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = -0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = -1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = 1.5':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = NaN':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = Infinity':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = the empty string':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = "x"':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = " padded "':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = an empty array':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = an empty object':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters + unknown key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters + own __proto__ key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters.fields = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = undefined':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = true':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = 0':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = -0':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = -1':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = 1.5':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = NaN':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = Infinity':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = the empty string':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = "x"':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = " padded "':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = an empty array':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = an empty object': 'accepted 3ef4244c80d7230ebc1fd7c5',
  'parseSessionQueryRequest | full request: filters.fields removed':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters.fields + unknown key':
    'refused SessionQueryValidationError: Unknown session field filter: unexpected',
  'parseSessionQueryRequest | full request: filters.fields + own __proto__ key':
    'refused SessionQueryValidationError: Unknown session field filter: __proto__',
  'parseSessionQueryRequest | full request: filters.fields.campaign = null':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = undefined':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = true':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = 0':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = -0':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = -1':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = 1.5':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = NaN':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = Infinity':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = the empty string':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = " padded "':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = an empty array':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign = an empty object':
    'refused SessionQueryValidationError: filters.fields.campaign must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.campaign removed': 'accepted 9f87f0f1fb27d293dfd9cfc5',
  'parseSessionQueryRequest | full request: filters.fields.model = null':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = undefined':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = true':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = 0':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = -0':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = -1':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = 1.5':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = NaN':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = Infinity':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = the empty string':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = "x"': 'accepted 14f1de870d78056ae184b7ac',
  'parseSessionQueryRequest | full request: filters.fields.model = " padded "':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = an empty array':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model = an empty object':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.model removed': 'accepted e539d2905f03f431d5e35d76',
  'parseSessionQueryRequest | full request: filters.fields.project = null':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = undefined':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = true':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = 0':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = -0':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = -1':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = 1.5':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = NaN':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = Infinity':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = the empty string':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = "x"': 'accepted e94f151c64306ffb88def7b8',
  'parseSessionQueryRequest | full request: filters.fields.project = " padded "':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = an empty array':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project = an empty object':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.project removed': 'accepted c426ae6b7fde1575a1107046',
  'parseSessionQueryRequest | full request: filters.fields.provider = null':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = undefined':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = true':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = 0':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = -0':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = -1':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = 1.5':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = NaN':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = Infinity':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = the empty string':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = "x"': 'accepted 2c13bdad8ae6c9b601611d86',
  'parseSessionQueryRequest | full request: filters.fields.provider = " padded "':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = an empty array':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider = an empty object':
    'refused SessionQueryValidationError: filters.fields.provider must be a non-empty trimmed string',
  'parseSessionQueryRequest | full request: filters.fields.provider removed': 'accepted c0105c7e2d3a7aa1ae3c066e',
  'parseSessionQueryRequest | full request: filters.harness = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = undefined':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = true':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = 0':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = -0':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = -1':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = 1.5':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = NaN':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = Infinity':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = the empty string':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = "x"':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = " padded "':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = an empty array': 'accepted 3784d194730f25046a3565da',
  'parseSessionQueryRequest | full request: filters.harness = an empty object':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness removed':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters.harness with a leading hole':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness with its first element repeated':
    'accepted ed5b61286804c5e8827963ca',
  'parseSessionQueryRequest | full request: filters.harness.0 = null':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.0 = undefined':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.0 = true':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.0 = 0':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.0 = -0':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.0 = -1':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.0 = 1.5':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.0 = NaN':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.0 = Infinity':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.0 = the empty string':
    'refused SessionQueryValidationError: filters.harness contains an invalid string',
  'parseSessionQueryRequest | full request: filters.harness.0 = "x"': 'accepted 88102f3e9079e6a2befa3e0f',
  'parseSessionQueryRequest | full request: filters.harness.0 = " padded "': 'accepted 98f1898ab4f20080340b77eb',
  'parseSessionQueryRequest | full request: filters.harness.0 = an empty array':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.0 = an empty object':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = null':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = undefined':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = true':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = 0':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = -0':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = -1':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = 1.5':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = NaN':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = Infinity':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = the empty string':
    'refused SessionQueryValidationError: filters.harness contains an invalid string',
  'parseSessionQueryRequest | full request: filters.harness.2 = "x"': 'accepted 88102f3e9079e6a2befa3e0f',
  'parseSessionQueryRequest | full request: filters.harness.2 = " padded "': 'accepted 98f1898ab4f20080340b77eb',
  'parseSessionQueryRequest | full request: filters.harness.2 = an empty array':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.harness.2 = an empty object':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = undefined':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters.localTimeCell = true':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = 0':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = -0':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = -1':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = 1.5':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = NaN':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = Infinity':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = the empty string':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = "x"':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = " padded "':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = an empty array':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = an empty object':
    'refused SessionQueryValidationError: filters.localTimeCell has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters.localTimeCell removed': 'accepted 06fb2bb147f7c702e94f0dcf',
  'parseSessionQueryRequest | full request: filters.localTimeCell + unknown key':
    'refused SessionQueryValidationError: filters.localTimeCell has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters.localTimeCell + own __proto__ key':
    'refused SessionQueryValidationError: filters.localTimeCell has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = null':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = undefined':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = true':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = 0': 'accepted 702f3988ca269d9d92be93e7',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = -0': 'accepted 809c990d0ea5ec323bd9dc1a',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = -1':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = 1.5':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = NaN':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = Infinity':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = the empty string':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = "x"':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = " padded "':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = an empty array':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour = an empty object':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.hour removed':
    'refused SessionQueryValidationError: filters.localTimeCell has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = null':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = undefined':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = true':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = 0': 'accepted c8bf3e164fe7c676317b3260',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = -0': 'accepted e358db645d9e600fd824e364',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = -1':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = 1.5':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = NaN':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = Infinity':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = the empty string':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = "x"':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = " padded "':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = an empty array':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday = an empty object':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseSessionQueryRequest | full request: filters.localTimeCell.weekday removed':
    'refused SessionQueryValidationError: filters.localTimeCell has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters.machine = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = undefined':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = true':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = 0':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = -0':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = -1':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = 1.5':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = NaN':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = Infinity':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = the empty string':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = "x"':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = " padded "':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = an empty array': 'accepted c90f73b03dc0f30bd2e56518',
  'parseSessionQueryRequest | full request: filters.machine = an empty object':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine removed':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters.machine with a leading hole':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine with its first element repeated':
    'accepted ed5b61286804c5e8827963ca',
  'parseSessionQueryRequest | full request: filters.machine.0 = null':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine.0 = undefined':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine.0 = true':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine.0 = 0':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine.0 = -0':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine.0 = -1':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine.0 = 1.5':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine.0 = NaN':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine.0 = Infinity':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine.0 = the empty string':
    'refused SessionQueryValidationError: filters.machine contains an invalid string',
  'parseSessionQueryRequest | full request: filters.machine.0 = "x"': 'accepted ec3cdc2c66e9f224735d0506',
  'parseSessionQueryRequest | full request: filters.machine.0 = " padded "': 'accepted fb81aa07f1993c04ea0dd771',
  'parseSessionQueryRequest | full request: filters.machine.0 = an empty array':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.machine.0 = an empty object':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = undefined':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters.origin = true':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = 0':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = -0':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = -1':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = 1.5':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = NaN':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = Infinity':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = the empty string':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = "x"':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = " padded "':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = an empty array': 'accepted 5c3f32c364ffd29e9daf74dc',
  'parseSessionQueryRequest | full request: filters.origin = an empty object':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin removed': 'accepted 5c3f32c364ffd29e9daf74dc',
  'parseSessionQueryRequest | full request: filters.origin with a leading hole':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin with its first element repeated':
    'accepted ed5b61286804c5e8827963ca',
  'parseSessionQueryRequest | full request: filters.origin.0 = null':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.0 = undefined':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.0 = true':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.0 = 0':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.0 = -0':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.0 = -1':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.0 = 1.5':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.0 = NaN':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.0 = Infinity':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.0 = the empty string':
    'refused SessionQueryValidationError: filters.origin contains an invalid string',
  'parseSessionQueryRequest | full request: filters.origin.0 = "x"':
    'refused SessionQueryValidationError: filters.origin contains an invalid origin',
  'parseSessionQueryRequest | full request: filters.origin.0 = " padded "':
    'refused SessionQueryValidationError: filters.origin contains an invalid origin',
  'parseSessionQueryRequest | full request: filters.origin.0 = an empty array':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.0 = an empty object':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = null':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = undefined':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = true':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = 0':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = -0':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = -1':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = 1.5':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = NaN':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = Infinity':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = the empty string':
    'refused SessionQueryValidationError: filters.origin contains an invalid string',
  'parseSessionQueryRequest | full request: filters.origin.1 = "x"':
    'refused SessionQueryValidationError: filters.origin contains an invalid origin',
  'parseSessionQueryRequest | full request: filters.origin.1 = " padded "':
    'refused SessionQueryValidationError: filters.origin contains an invalid origin',
  'parseSessionQueryRequest | full request: filters.origin.1 = an empty array':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.origin.1 = an empty object':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseSessionQueryRequest | full request: filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = undefined':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = true':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = 0':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = -0':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = -1':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = 1.5':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = NaN':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = Infinity':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = the empty string': 'accepted 4b5bc082fc858726c5fe7f7d',
  'parseSessionQueryRequest | full request: filters.query = "x"': 'accepted 457d4de743e9833863a362b1',
  'parseSessionQueryRequest | full request: filters.query = " padded "': 'accepted f65ef5d13e7a11e49d922f4c',
  'parseSessionQueryRequest | full request: filters.query = an empty array':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = an empty object':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query removed':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | full request: pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = undefined':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = true':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = 0':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = -0':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = -1':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = 1.5':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = NaN':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = Infinity':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = the empty string':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = "x"':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = " padded "':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = an empty array':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = an empty object':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionQueryRequest | full request: range = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = undefined':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = true':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = 0': 'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = -0': 'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = -1': 'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = 1.5':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = NaN':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = Infinity':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = the empty string':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = "x"':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = " padded "':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = an empty array':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = an empty object':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionQueryRequest | full request: range removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionQueryRequest | full request: range + unknown key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionQueryRequest | full request: range + own __proto__ key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionQueryRequest | full request: range.from = null': 'accepted cd529fab3007f6a2f8f600ea',
  'parseSessionQueryRequest | full request: range.from = undefined':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.from = true':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.from = 0':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.from = -0':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.from = -1':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.from = 1.5':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.from = NaN':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.from = Infinity':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.from = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.from = the empty string':
    'refused SessionQueryValidationError: range.from must be a canonical ISO timestamp',
  'parseSessionQueryRequest | full request: range.from = "x"':
    'refused SessionQueryValidationError: range.from must be a canonical ISO timestamp',
  'parseSessionQueryRequest | full request: range.from = " padded "':
    'refused SessionQueryValidationError: range.from must be a canonical ISO timestamp',
  'parseSessionQueryRequest | full request: range.from = an empty array':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.from = an empty object':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.from removed':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionQueryRequest | full request: range.to = null': 'accepted 22edc9814ae13d10ced18483',
  'parseSessionQueryRequest | full request: range.to = undefined':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.to = true':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.to = 0':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.to = -0':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.to = -1':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.to = 1.5':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.to = NaN':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.to = Infinity':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.to = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.to = the empty string':
    'refused SessionQueryValidationError: range.to must be a canonical ISO timestamp',
  'parseSessionQueryRequest | full request: range.to = "x"':
    'refused SessionQueryValidationError: range.to must be a canonical ISO timestamp',
  'parseSessionQueryRequest | full request: range.to = " padded "':
    'refused SessionQueryValidationError: range.to must be a canonical ISO timestamp',
  'parseSessionQueryRequest | full request: range.to = an empty array':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.to = an empty object':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseSessionQueryRequest | full request: range.to removed':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionQueryRequest | full request: revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = undefined':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = true':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = 0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = -0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = -1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = 1.5':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = NaN':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = Infinity':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = the empty string':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = "x"': 'accepted 12ccc290ad25fc0cdadad88f',
  'parseSessionQueryRequest | full request: revision = " padded "':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = an empty array':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = an empty object':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionQueryRequest | full request: sort = null':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = undefined':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = true':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = 0':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = -0':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = -1':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = 1.5':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = NaN':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = Infinity':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = the empty string':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = "x"':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = " padded "':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = an empty array':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort = an empty object':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: sort removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionQueryRequest | full request: sort with a leading hole': 'accepted 5f173828117a488dcc853d7b',
  'parseSessionQueryRequest | full request: sort with its first element repeated':
    'refused SessionQueryValidationError: sort contains duplicate field: date',
  'parseSessionQueryRequest | full request: sort.0 = null':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = undefined':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = true':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = 0':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = -0':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = -1':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = 1.5':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = NaN':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = Infinity':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = the empty string':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = "x"':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = " padded "':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = an empty array':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = an empty object':
    'refused SessionQueryValidationError: sort[0] has unknown or missing fields',
  'parseSessionQueryRequest | full request: sort.0 + unknown key':
    'refused SessionQueryValidationError: sort[0] has unknown or missing fields',
  'parseSessionQueryRequest | full request: sort.0 + own __proto__ key':
    'refused SessionQueryValidationError: sort[0] has unknown or missing fields',
  'parseSessionQueryRequest | full request: sort.0.desc = null':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = undefined':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = 0': 'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = -0':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = -1':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = 1.5':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = NaN':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = Infinity':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = the empty string':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = "x"':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = " padded "':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = an empty array':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc = an empty object':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.desc removed':
    'refused SessionQueryValidationError: sort[0] has unknown or missing fields',
  'parseSessionQueryRequest | full request: sort.0.id = null':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = undefined':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = true':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = 0': 'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = -0': 'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = -1': 'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = 1.5': 'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = NaN': 'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = Infinity':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = the empty string':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = "x"': 'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = " padded "':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = an empty array':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id = an empty object':
    'refused SessionQueryValidationError: sort[0] is invalid',
  'parseSessionQueryRequest | full request: sort.0.id removed':
    'refused SessionQueryValidationError: sort[0] has unknown or missing fields',
  'parseSessionQueryRequest | full request: sort.1 = null':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = undefined':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = true':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = 0':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = -0':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = -1':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = 1.5':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = NaN':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = Infinity':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = the empty string':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = "x"':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = " padded "':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = an empty array':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: sort.1 = an empty object':
    'refused SessionQueryValidationError: sort[1] has unknown or missing fields',
  'parseSessionQueryRequest | full request: sort.1 + unknown key':
    'refused SessionQueryValidationError: sort[1] has unknown or missing fields',
  'parseSessionQueryRequest | full request: sort.1 + own __proto__ key':
    'refused SessionQueryValidationError: sort[1] has unknown or missing fields',
  'parseSessionQueryRequest | full request: sort.1.desc = null':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = undefined':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = true': 'accepted c1584e0b24515033d7d2e0a4',
  'parseSessionQueryRequest | full request: sort.1.desc = 0': 'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = -0':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = -1':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = 1.5':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = NaN':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = Infinity':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = the empty string':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = "x"':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = " padded "':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = an empty array':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc = an empty object':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.desc removed':
    'refused SessionQueryValidationError: sort[1] has unknown or missing fields',
  'parseSessionQueryRequest | full request: sort.1.id = null':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = undefined':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = true':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = 0': 'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = -0': 'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = -1': 'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = 1.5': 'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = NaN': 'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = Infinity':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = the empty string':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = "x"': 'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = " padded "':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = an empty array':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id = an empty object':
    'refused SessionQueryValidationError: sort[1] is invalid',
  'parseSessionQueryRequest | full request: sort.1.id removed':
    'refused SessionQueryValidationError: sort[1] has unknown or missing fields',
  'parseSessionQueryRequest | full request: cursor = null and filters = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: cursor = null and filters + unknown key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionQueryRequest | full request: cursor = null and filters.fields = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: cursor = null and filters.fields + unknown key':
    'refused SessionQueryValidationError: Unknown session field filter: unexpected',
  'parseSessionQueryRequest | full request: cursor = null and filters.harness = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: cursor = null and filters.localTimeCell = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: cursor = null and filters.localTimeCell + unknown key':
    'refused SessionQueryValidationError: filters.localTimeCell has unknown or missing fields',
  'parseSessionQueryRequest | full request: cursor = null and filters.machine = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: cursor = null and filters.origin = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: cursor = null and filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: cursor = null and pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: cursor = null and range = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: cursor = null and range + unknown key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionQueryRequest | full request: cursor = null and range.from = null': 'accepted cd529fab3007f6a2f8f600ea',
  'parseSessionQueryRequest | full request: cursor = null and range.to = null': 'accepted 22edc9814ae13d10ced18483',
  'parseSessionQueryRequest | full request: cursor = null and revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: cursor = null and sort = null':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: cursor = null and sort.0 = null':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: cursor = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: sort[0] has unknown or missing fields',
  'parseSessionQueryRequest | full request: cursor = null and sort.1 = null':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: cursor = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: sort[1] has unknown or missing fields',
  'parseSessionQueryRequest | full request: filters = null and pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: filters = null and range = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = null and range + unknown key':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = null and range.from = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = null and range.to = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = null and revision = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = null and sort = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = null and sort.0 = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = null and sort.1 = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and filters.harness = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and filters.localTimeCell = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and filters.localTimeCell + unknown key':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and filters.machine = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and filters.origin = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.fields = null and filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.fields = null and pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: filters.fields = null and range = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and range + unknown key':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and range.from = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and range.to = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and revision = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and sort = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and sort.0 = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and sort.1 = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.fields = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseSessionQueryRequest | full request: filters.harness = null and filters.localTimeCell = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and filters.localTimeCell + unknown key':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and filters.machine = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and filters.origin = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.harness = null and pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: filters.harness = null and range = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and range + unknown key':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and range.from = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and range.to = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and revision = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and sort = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and sort.0 = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and sort.1 = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.harness = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and filters.machine = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and filters.origin = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and range = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and range + unknown key':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and range.from = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and range.to = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and revision = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and sort = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and sort.0 = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and sort.1 = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.localTimeCell = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseSessionQueryRequest | full request: filters.machine = null and filters.origin = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = null and filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.machine = null and pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: filters.machine = null and range = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = null and range + unknown key':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = null and range.from = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = null and range.to = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = null and revision = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = null and sort = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = null and sort.0 = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = null and sort.1 = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.machine = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = null and filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.origin = null and pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: filters.origin = null and range = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = null and range + unknown key':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = null and range.from = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = null and range.to = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = null and revision = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = null and sort = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = null and sort.0 = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = null and sort.1 = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.origin = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseSessionQueryRequest | full request: filters.query = null and pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: filters.query = null and range = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = null and range + unknown key':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = null and range.from = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = null and range.to = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = null and revision = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = null and sort = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = null and sort.0 = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = null and sort.1 = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: filters.query = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseSessionQueryRequest | full request: pageSize = null and range = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = null and range + unknown key':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = null and range.from = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = null and range.to = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = null and revision = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = null and sort = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = null and sort.0 = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = null and sort.1 = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: pageSize = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionQueryRequest | full request: range = null and revision = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = null and sort = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = null and sort.0 = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = null and sort.1 = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionQueryRequest | full request: range.from = null and range.to = null': 'accepted cd7753e98c68357fd58a5460',
  'parseSessionQueryRequest | full request: range.from = null and revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: range.from = null and sort = null':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: range.from = null and sort.0 = null':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: range.from = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: sort[0] has unknown or missing fields',
  'parseSessionQueryRequest | full request: range.from = null and sort.1 = null':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: range.from = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: sort[1] has unknown or missing fields',
  'parseSessionQueryRequest | full request: range.to = null and revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: range.to = null and sort = null':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionQueryRequest | full request: range.to = null and sort.0 = null':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: range.to = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: sort[0] has unknown or missing fields',
  'parseSessionQueryRequest | full request: range.to = null and sort.1 = null':
    'refused SessionQueryValidationError: sort[1] must be an object',
  'parseSessionQueryRequest | full request: range.to = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: sort[1] has unknown or missing fields',
  'parseSessionQueryRequest | full request: revision = null and sort = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = null and sort.0 = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = null and sort.0 + unknown key':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = null and sort.1 = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: revision = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionQueryRequest | full request: sort.0 = null and sort.1 = null':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionQueryRequest | full request: sort.0 = null and sort.1 + unknown key':
    'refused SessionQueryValidationError: sort[0] must be an object',
  'parseSessionCampaignChildrenRequest | valid': 'accepted eb54861ab29e31bfb9829ac3',
  'parseSessionCampaignChildrenRequest | campaignKey padded':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | campaignKey at 512': 'accepted a5cf438f48e3df53ace5392d',
  'parseSessionCampaignChildrenRequest | campaignKey at 513':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | a bad key and a bad query':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  // recorded on 0df382d8 (the parsers of 0833f005), 2026-12-07, after review round 1
  'parseSessionCampaignChildrenRequest | a query that lengthens when lower-cased': 'accepted c140803e57a7aba72dd2f21b',
  'parseSessionCampaignChildrenRequest | children request: (root) = null':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = undefined':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = true':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = 0':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = -0':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = -1':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = 1.5':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = NaN':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = Infinity':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = the empty string':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = "x"':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = " padded "':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = an empty array':
    'refused SessionQueryValidationError: campaign children request must be an object',
  'parseSessionCampaignChildrenRequest | children request: (root) = an empty object':
    'refused SessionQueryValidationError: campaign children request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: (root) + unknown key':
    'refused SessionQueryValidationError: campaign children request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: (root) + own __proto__ key':
    'refused SessionQueryValidationError: campaign children request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = null':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = undefined':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = true':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = 0':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = -0':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = -1':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = 1.5':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = NaN':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = Infinity':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = the empty string':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = "x"': 'accepted 210046cc0fe740bc08753050',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = " padded "':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = an empty array':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = an empty object':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey removed':
    'refused SessionQueryValidationError: campaign children request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query = null':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = undefined':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = true':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = 0':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = -0':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = -1':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = 1.5':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = NaN':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = Infinity':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = the empty string':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = "x"':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = " padded "':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = an empty array':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionCampaignChildrenRequest | children request: query = an empty object':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query removed':
    'refused SessionQueryValidationError: campaign children request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query + unknown key':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query + own __proto__ key':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = undefined':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = true':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = 0':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = -0':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = -1':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = 1.5':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = NaN':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = Infinity':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = the empty string':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = "x"': 'accepted a2d91532c488dd57bd60cc0a',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = " padded "':
    'accepted eed0bf988e7b4084dd34c4e4',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = an empty array':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = an empty object':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionCampaignChildrenRequest | children request: query.cursor removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.filters = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = undefined':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = true':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = 0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = -0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = -1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = 1.5':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = NaN':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = Infinity':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = the empty string':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = "x"':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = " padded "':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = an empty array':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = an empty object':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.filters removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.filters + unknown key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.filters + own __proto__ key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = undefined':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = true':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = 0':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = -0':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = -1':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = 1.5':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = NaN':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = Infinity':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = the empty string':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = "x"':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = " padded "':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = an empty array':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = an empty object':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.range = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = undefined':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = true':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = 0':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = -0':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = -1':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = 1.5':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = NaN':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = Infinity':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = the empty string':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = "x"':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = " padded "':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = an empty array':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = an empty object':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.range removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.range + unknown key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.range + own __proto__ key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = undefined':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = true':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = 0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = -0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = -1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = 1.5':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = NaN':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = Infinity':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = the empty string':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = "x"': 'accepted 5a0f49233870c233602b7e35',
  'parseSessionCampaignChildrenRequest | children request: query.revision = " padded "':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = an empty array':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision = an empty object':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.revision removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.sort = null':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = undefined':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = true':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = 0':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = -0':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = -1':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = 1.5':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = NaN':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = Infinity':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = the empty string':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = "x"':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = " padded "':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = an empty array':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort = an empty object':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.sort removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.sort with a leading hole':
    'accepted d69b81e56365257bd3e29773',
  'parseSessionCampaignChildrenRequest | children request: query.sort with its first element repeated':
    'refused SessionQueryValidationError: sort contains duplicate field: date',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = null and query = null':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = null and query + unknown key':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = null and query.cursor = null':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = null and query.filters = null':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = null and query.filters + unknown key':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = null and query.pageSize = null':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = null and query.range = null':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = null and query.range + unknown key':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = null and query.revision = null':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: campaignKey = null and query.sort = null':
    'refused SessionQueryValidationError: campaignKey must be a non-empty trimmed string',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = null and query.filters = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = null and query.filters + unknown key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = null and query.pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = null and query.range = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = null and query.range + unknown key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = null and query.revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionCampaignChildrenRequest | children request: query.cursor = null and query.sort = null':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionCampaignChildrenRequest | children request: query.filters = null and query.pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.filters = null and query.range = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = null and query.range + unknown key':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = null and query.revision = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.filters = null and query.sort = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = null and query.range = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = null and query.range + unknown key':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = null and query.revision = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.pageSize = null and query.sort = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionCampaignChildrenRequest | children request: query.range = null and query.revision = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.range = null and query.sort = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionCampaignChildrenRequest | children request: query.revision = null and query.sort = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | valid': 'accepted df17a64ddc2967412abcc5e6',
  'parseSessionNeighborRequest | rowId at 4096': 'accepted 7b0a0c0402d37b9ed376dd4c',
  'parseSessionNeighborRequest | rowId at 4097':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | rowId padded':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | a bad query and a bad rowId':
    'refused SessionQueryValidationError: session query request must be an object',
  // recorded on 0df382d8 (the parsers of 0833f005), 2026-12-07, after review round 1
  'parseSessionNeighborRequest | a query that lengthens when lower-cased': 'accepted aa177c4d7363497ba1190c36',
  'parseSessionNeighborRequest | neighbor request: (root) = null':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = undefined':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = true':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = 0':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = -0':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = -1':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = 1.5':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = NaN':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = Infinity':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = the empty string':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = "x"':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = " padded "':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = an empty array':
    'refused SessionQueryValidationError: session neighbor request must be an object',
  'parseSessionNeighborRequest | neighbor request: (root) = an empty object':
    'refused SessionQueryValidationError: session neighbor request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: (root) + unknown key':
    'refused SessionQueryValidationError: session neighbor request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session neighbor request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query = null':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = undefined':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = true':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = 0':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = -0':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = -1':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = 1.5':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = NaN':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = Infinity':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = the empty string':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = "x"':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = " padded "':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = an empty array':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query = an empty object':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query removed':
    'refused SessionQueryValidationError: session neighbor request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query + unknown key':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query + own __proto__ key':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.cursor = undefined':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor = true':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor = 0':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor = -0':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor = -1':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor = 1.5':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor = NaN':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor = Infinity':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor = the empty string':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor = "x"': 'accepted f215ef81ac64180082f06af0',
  'parseSessionNeighborRequest | neighbor request: query.cursor = " padded "': 'accepted fb68cdf76781f3431427af5c',
  'parseSessionNeighborRequest | neighbor request: query.cursor = an empty array':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor = an empty object':
    'refused SessionQueryValidationError: cursor must be a bounded opaque string or null',
  'parseSessionNeighborRequest | neighbor request: query.cursor removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.filters = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = undefined':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = true':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = 0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = -0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = -1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = 1.5':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = NaN':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = Infinity':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = the empty string':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = "x"':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = " padded "':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = an empty array':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = an empty object':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.filters removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.filters + unknown key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.filters + own __proto__ key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = undefined':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = true':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = 0':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = -0':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = -1':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = 1.5':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = NaN':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = Infinity':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = the empty string':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = "x"':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = " padded "':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = an empty array':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = an empty object':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.range = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = undefined':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = true':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = 0':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = -0':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = -1':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = 1.5':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = NaN':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = Infinity':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = the empty string':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = "x"':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = " padded "':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = an empty array':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = an empty object':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.range removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.range + unknown key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.range + own __proto__ key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = undefined':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = true':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = 0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = -0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = -1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = 1.5':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = NaN':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = Infinity':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = the empty string':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = "x"': 'accepted fb9cec89d405924ded800f4b',
  'parseSessionNeighborRequest | neighbor request: query.revision = " padded "':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = an empty array':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = an empty object':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.sort = null':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = undefined':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = true':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = 0':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = -0':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = -1':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = 1.5':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = NaN':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = Infinity':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = the empty string':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = "x"':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = " padded "':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = an empty array':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort = an empty object':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.sort removed':
    'refused SessionQueryValidationError: request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.sort with a leading hole': 'accepted d1824d655583101d6925f009',
  'parseSessionNeighborRequest | neighbor request: query.sort with its first element repeated':
    'refused SessionQueryValidationError: sort contains duplicate field: date',
  'parseSessionNeighborRequest | neighbor request: rowId = null':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = undefined':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = true':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = 0':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = -0':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = -1':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = 1.5':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = NaN':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = Infinity':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = the empty string':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = "x"': 'accepted 2d47b47d6b42c1d19b5c7e26',
  'parseSessionNeighborRequest | neighbor request: rowId = " padded "':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = an empty array':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId = an empty object':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: rowId removed':
    'refused SessionQueryValidationError: session neighbor request has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query = null and rowId = null':
    'refused SessionQueryValidationError: session query request must be an object',
  'parseSessionNeighborRequest | neighbor request: query.cursor = null and query.filters = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.cursor = null and query.filters + unknown key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.cursor = null and query.pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.cursor = null and query.range = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.cursor = null and query.range + unknown key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseSessionNeighborRequest | neighbor request: query.cursor = null and query.revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.cursor = null and query.sort = null':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionNeighborRequest | neighbor request: query.cursor = null and rowId = null':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionNeighborRequest | neighbor request: query.filters = null and query.pageSize = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.filters = null and query.range = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = null and query.range + unknown key':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = null and query.revision = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = null and query.sort = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.filters = null and rowId = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = null and query.range = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = null and query.range + unknown key':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = null and query.revision = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = null and query.sort = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.pageSize = null and rowId = null':
    'refused SessionQueryValidationError: pageSize must be between 1 and 200',
  'parseSessionNeighborRequest | neighbor request: query.range = null and query.revision = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = null and query.sort = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.range = null and rowId = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseSessionNeighborRequest | neighbor request: query.revision = null and query.sort = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.revision = null and rowId = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseSessionNeighborRequest | neighbor request: query.sort = null and rowId = null':
    'refused SessionQueryValidationError: sort must be a non-empty bounded array',
  'parseSessionLookupRequest | valid': 'accepted a06297cb3847cbb98a42258f',
  'parseSessionLookupRequest | with a source': 'accepted 122eb48aa24c4cd0e1235559',
  'parseSessionLookupRequest | source undefined':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | revision padded':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | revision at 4096': 'accepted e30f8b8b20af59af21f681c8',
  'parseSessionLookupRequest | revision at 4097':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | source id at 4096': 'accepted c877ff47459777b5ecc461f2',
  'parseSessionLookupRequest | source id at 4097':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | source keys in another order': 'accepted 79ec51dc84dc38d64a89472e',
  'parseSessionLookupRequest | lookup request: (root) = null':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = undefined':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = true':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = 0':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = -0':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = -1':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = 1.5':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = NaN':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = Infinity':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = the empty string':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = "x"':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = " padded "':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = an empty array':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | lookup request: (root) = an empty object':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | lookup request: (root) + unknown key':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | lookup request: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | lookup request: revision = null':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = undefined':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = true':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = 0':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = -0':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = -1':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = 1.5':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = NaN':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = Infinity':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = the empty string':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = "x"': 'accepted 0cc504a03d810b18a5a7c829',
  'parseSessionLookupRequest | lookup request: revision = " padded "':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = an empty array':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision = an empty object':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: revision removed':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | lookup request: rowId = null':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = undefined':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = true':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = 0':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = -0':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = -1':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = 1.5':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = NaN':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = Infinity':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = the empty string':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = "x"': 'accepted 9cadc505c6980da0d056de0a',
  'parseSessionLookupRequest | lookup request: rowId = " padded "':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = an empty array':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId = an empty object':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | lookup request: rowId removed':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: (root) = null':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = undefined':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = true':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = 0':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = -0':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = -1':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = 1.5':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = NaN':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = Infinity':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = the empty string':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = "x"':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = " padded "':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = an empty array':
    'refused SessionQueryValidationError: session lookup request must be an object',
  'parseSessionLookupRequest | sourced lookup request: (root) = an empty object':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: (root) + unknown key':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: revision = null':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = undefined':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = true':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = 0':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = -0':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = -1':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = 1.5':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = NaN':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = Infinity':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = the empty string':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = "x"': 'accepted 77f59f04ab0bc510d30e8f6a',
  'parseSessionLookupRequest | sourced lookup request: revision = " padded "':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = an empty array':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = an empty object':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision removed':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: rowId = null':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = undefined':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = true':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = 0':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = -0':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = -1':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = 1.5':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = NaN':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = Infinity':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = the empty string':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = "x"': 'accepted 877555da39987e50ad9054c2',
  'parseSessionLookupRequest | sourced lookup request: rowId = " padded "':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = an empty array':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = an empty object':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId removed':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: source = null':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = undefined':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: source = true':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = 0':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = -0':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = -1':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = 1.5':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = NaN':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = Infinity':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = the empty string':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = "x"':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = " padded "':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = an empty array':
    'refused SessionQueryValidationError: session lookup request.source must be an object',
  'parseSessionLookupRequest | sourced lookup request: source = an empty object':
    'refused SessionQueryValidationError: session lookup request.source has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: source removed': 'accepted a06297cb3847cbb98a42258f',
  'parseSessionLookupRequest | sourced lookup request: source + unknown key':
    'refused SessionQueryValidationError: session lookup request.source has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: source + own __proto__ key':
    'refused SessionQueryValidationError: session lookup request.source has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: source.harness = null':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = undefined':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = true':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = 0':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = -0':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = -1':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = 1.5':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = NaN':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = Infinity':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = the empty string':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = "x"': 'accepted b545ad2da3042165f9039c14',
  'parseSessionLookupRequest | sourced lookup request: source.harness = " padded "':
    'accepted c47818595f73be357af803ab',
  'parseSessionLookupRequest | sourced lookup request: source.harness = an empty array':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = an empty object':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness removed':
    'refused SessionQueryValidationError: session lookup request.source has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = null':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = undefined':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = true':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = 0':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = -0':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = -1':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = 1.5':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = NaN':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = Infinity':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = the empty string':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = "x"': 'accepted cf59095948b8a732667af0f6',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = " padded "':
    'accepted 94ce0237f5412199c733617c',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = an empty array':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = an empty object':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId removed':
    'refused SessionQueryValidationError: session lookup request.source has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = null':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = undefined':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = true':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = 0':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = -0':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = -1':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = 1.5':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = NaN':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = Infinity':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = the empty string':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = "x"':
    'accepted 7c86f8ad4f6b310bb5746d4b',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = " padded "':
    'accepted adeff6579ab19d8639e1f936',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = an empty array':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId = an empty object':
    'refused SessionQueryValidationError: source.sourceSessionId must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.sourceSessionId removed':
    'refused SessionQueryValidationError: session lookup request.source has unknown or missing fields',
  'parseSessionLookupRequest | sourced lookup request: revision = null and rowId = null':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = null and source = null':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = null and source + unknown key':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = null and source.harness = null':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = null and source.machineId = null':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: revision = null and source.sourceSessionId = null':
    'refused SessionQueryValidationError: revision must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = null and source = null':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = null and source + unknown key':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = null and source.harness = null':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = null and source.machineId = null':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: rowId = null and source.sourceSessionId = null':
    'refused SessionQueryValidationError: rowId must be a non-empty trimmed string',
  'parseSessionLookupRequest | sourced lookup request: source.harness = null and source.machineId = null':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.harness = null and source.sourceSessionId = null':
    'refused SessionQueryValidationError: source.harness must be a non-empty string of at most 4096',
  'parseSessionLookupRequest | sourced lookup request: source.machineId = null and source.sourceSessionId = null':
    'refused SessionQueryValidationError: source.machineId must be a non-empty string of at most 4096',
  'parseSessionPresentationRow | a plain row': 'accepted 1fd5deed228c615c52af8ae3',
  'parseSessionPresentationRow | a campaign row': 'accepted 36c72e7228c41d7a75c0a6b0',
  'parseSessionPresentationRow | a campaign row without priceMeasurement':
    'refused SessionQueryValidationError: row.priceMeasurement is required for campaign rows',
  'parseSessionPresentationRow | a plain row with campaign counts': 'accepted 22ecc3da2eb01ded293231ef',
  'parseSessionPresentationRow | an unknown actual count without a subtotal':
    'refused SessionQueryValidationError: row.campaignActualUnknownCount requires a known costActual subtotal',
  'parseSessionPresentationRow | an unknown quota count with a subtotal': 'accepted d272328bec34abbd124ed2f1',
  'parseSessionPresentationRow | an unknown quota count of 0':
    'refused SessionQueryValidationError: row.campaignQuotaUnknownCount must be a positive safe integer',
  'parseSessionPresentationRow | a priceMeasurement disagreeing with costApprox':
    'refused SessionQueryValidationError: row.priceMeasurement must match the campaign API value',
  'parseSessionPresentationRow | a priceMeasurement disagreeing with costKnown':
    'refused SessionQueryValidationError: row.priceMeasurement must match the campaign API value',
  'parseSessionPresentationRow | an empty rowId': 'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | a padded campaignKey':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | inconsistent totals':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | inconsistent totals on a campaign row': 'accepted f6edf17bdd6181ba09aeb2c3',
  'parseSessionPresentationRow | an unknown origin':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | children':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: (root) = null':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = undefined':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = true':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = 0': 'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = -0': 'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = -1': 'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = 1.5': 'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = NaN': 'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = Infinity':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = the empty string':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = "x"': 'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = " padded "':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = an empty array':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | plain row: (root) = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: (root) + unknown key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: (root) + own __proto__ key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = null':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: activeDate = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: activeDate removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = 0': 'accepted 37e1ed4da1ad30638306cfef',
  'parseSessionPresentationRow | plain row: calls = -0': 'accepted 592b8a3b77d890a4a3e042d4',
  'parseSessionPresentationRow | plain row: calls = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: calls removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costActual = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costActual = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costActual = 0': 'accepted 9896cad6f9f066ce5b61368a',
  'parseSessionPresentationRow | plain row: costActual = -0': 'accepted 6c7ad92440e880a1b27e44b7',
  'parseSessionPresentationRow | plain row: costActual = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costActual = 1.5': 'accepted 7fc75a8ec228da924e400b59',
  'parseSessionPresentationRow | plain row: costActual = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costActual = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costActual = MAX_SAFE_INTEGER + 1': 'accepted 33c3fd509d0ab7b5d73a8c9f',
  'parseSessionPresentationRow | plain row: costActual = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costActual = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costActual = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costActual = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costActual = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costActual removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox = 0': 'accepted 97b24f66138efd4e6f6a6320',
  'parseSessionPresentationRow | plain row: costApprox = -0': 'accepted 66a6b15fc7478ded0e930316',
  'parseSessionPresentationRow | plain row: costApprox = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox = 1.5': 'accepted 8824eee89616591d932779af',
  'parseSessionPresentationRow | plain row: costApprox = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox = MAX_SAFE_INTEGER + 1': 'accepted 6d155f31035ce175fae950fe',
  'parseSessionPresentationRow | plain row: costApprox = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costApprox removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: costKnown removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = null': 'accepted b028ce81d72a1937112a787c',
  'parseSessionPresentationRow | plain row: date = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: date removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: durationMs = null': 'accepted 6c4efad56e800d162dfe7327',
  'parseSessionPresentationRow | plain row: durationMs = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: durationMs = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: durationMs = 0': 'accepted aa6c4fb37e5496c26558f8fc',
  'parseSessionPresentationRow | plain row: durationMs = -0': 'accepted d05a027cd400591e1a4f2960',
  'parseSessionPresentationRow | plain row: durationMs = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: durationMs = 1.5': 'accepted e5588bf0b66f69893ebc242a',
  'parseSessionPresentationRow | plain row: durationMs = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: durationMs = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: durationMs = MAX_SAFE_INTEGER + 1': 'accepted 4448b232aa6c2df46d55a0ed',
  'parseSessionPresentationRow | plain row: durationMs = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: durationMs = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: durationMs = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: durationMs = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: durationMs = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: durationMs removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = null':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: endDate = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: endDate removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = 0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: freshTokens = -0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: freshTokens = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: freshTokens removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = the empty string': 'accepted 0e03d7b14205d11ea1e04c60',
  'parseSessionPresentationRow | plain row: harness = "x"': 'accepted 859a4b26755fab1993533066',
  'parseSessionPresentationRow | plain row: harness = " padded "': 'accepted cf0c7c697d818d7979428a5f',
  'parseSessionPresentationRow | plain row: harness = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: harness removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = null':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: lineDelta = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = 0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: lineDelta = -0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: lineDelta = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: lineDelta removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = null':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: linesAdded = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = 0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: linesAdded = -0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: linesAdded = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesAdded removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = null':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: linesDeleted = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = 0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: linesDeleted = -0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: linesDeleted = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: linesDeleted removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = "x"': 'accepted b8259ef0cf78e8e681cde708',
  'parseSessionPresentationRow | plain row: model = " padded "': 'accepted 4de4fdc24da13532cf241d24',
  'parseSessionPresentationRow | plain row: model = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: model removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = the empty string':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: name = "x"':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: name = " padded "':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: name = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: name removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = the empty string': 'accepted 1a800ae02f43c53423c8b5a8',
  'parseSessionPresentationRow | plain row: project = "x"': 'accepted 2dc4116b7b6a2392db554c5b',
  'parseSessionPresentationRow | plain row: project = " padded "': 'accepted 6f342669364f552aec050ad8',
  'parseSessionPresentationRow | plain row: project = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: project removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = the empty string': 'accepted 6fa983da6725c97165208927',
  'parseSessionPresentationRow | plain row: provider = "x"': 'accepted 25a5be599f13ca1167694a8f',
  'parseSessionPresentationRow | plain row: provider = " padded "': 'accepted ad4dc44022ea611b7998f96f',
  'parseSessionPresentationRow | plain row: provider = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: provider removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = the empty string':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: sessionLabel = "x"':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: sessionLabel = " padded "':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: sessionLabel = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: sessionLabel removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = 0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: tokCr = -0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: tokCr = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCr removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = 0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: tokCw = -0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: tokCw = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokCw removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = 0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: tokIn = -0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: tokIn = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokIn removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = 0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: tokOut = -0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: tokOut = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokOut removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = 0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: tokenTotal = -0':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | plain row: tokenTotal = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tokenTotal removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = 0': 'accepted d1d9d5d1020818a860dd42f1',
  'parseSessionPresentationRow | plain row: tools = -0': 'accepted 1ceaf339f9ac7b5a8acf34fa',
  'parseSessionPresentationRow | plain row: tools = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: tools removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = 0': 'accepted fc61806d94d53cd86c0e30ce',
  'parseSessionPresentationRow | plain row: turns = -0': 'accepted ba8afecfae45a71e56bea821',
  'parseSessionPresentationRow | plain row: turns = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: turns removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = undefined': 'accepted a4f00131e2b5224d818b52da',
  'parseSessionPresentationRow | plain row: source = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source removed': 'accepted a092ac16df0f01cbc35314e3',
  'parseSessionPresentationRow | plain row: source + unknown key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source + own __proto__ key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = "x"': 'accepted 13ed005f642cdcc5dd7d68fa',
  'parseSessionPresentationRow | plain row: source.harnessKey = " padded "': 'accepted ac71d9d8089d2c95fb5f3ecc',
  'parseSessionPresentationRow | plain row: source.harnessKey = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.harnessKey removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = "x"': 'accepted 4f18db0d2471d57926e06e92',
  'parseSessionPresentationRow | plain row: source.machineId = " padded "': 'accepted e200406dfbcb986e85b28170',
  'parseSessionPresentationRow | plain row: source.machineId = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineId removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = the empty string':
    'accepted 861b8ae4aac0d7b75810298f',
  'parseSessionPresentationRow | plain row: source.machineLabel = "x"': 'accepted 64dfc1821e77835cdbcb5b04',
  'parseSessionPresentationRow | plain row: source.machineLabel = " padded "': 'accepted 1d6fd58e669f5af14e07cc96',
  'parseSessionPresentationRow | plain row: source.machineLabel = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.machineLabel removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = null': 'accepted bd366f8f36c506acdf868df5',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = undefined':
    'accepted 29a346de45b071baec4ce663',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = the empty string':
    'accepted aceb6141f1440eb4ea5402c2',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = "x"': 'accepted 184b7184cd8c9a1a9c040f78',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = " padded "':
    'accepted 42893d3d09c5d30e7ca58131',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.rootSourceSessionId removed': 'accepted 3d59d8e53a74853171754117',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = null': 'accepted eb7b004cfbf3d8b604936dd5',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = the empty string':
    'accepted 74f1b0145ab33d8b4e92a6e6',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = "x"': 'accepted 3f46ec20eb69eaec7dcfe3a4',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = " padded "': 'accepted ae6553b6717a43e05ed0fcf3',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.sourceSessionId = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: source.sourceSessionId removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = undefined': 'accepted c9448cbe0eac9dbf000bd909',
  'parseSessionPresentationRow | plain row: origin = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | plain row: origin removed': 'accepted c5d7c98e5644892d0c294543',
  'parseSessionPresentationRow | plain row: activeTime = null': 'accepted 481609a7ee5f44d0cc49da40',
  'parseSessionPresentationRow | plain row: activeTime = undefined':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | plain row: activeTime = true':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | plain row: activeTime = 0': 'accepted 20cfb70e24bd9f55ef6b4e60',
  'parseSessionPresentationRow | plain row: activeTime = -0': 'accepted 45101abd776eb58d980ef9af',
  'parseSessionPresentationRow | plain row: activeTime = -1': 'accepted 424cc8c6b86f29ed52f5ac21',
  'parseSessionPresentationRow | plain row: activeTime = 1.5': 'accepted 193b4f92ca6aa8242584c898',
  'parseSessionPresentationRow | plain row: activeTime = NaN':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | plain row: activeTime = Infinity':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | plain row: activeTime = MAX_SAFE_INTEGER + 1': 'accepted 6decc2fb8db95c8dbf08046a',
  'parseSessionPresentationRow | plain row: activeTime = the empty string':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | plain row: activeTime = "x"':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | plain row: activeTime = " padded "':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | plain row: activeTime = an empty array':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | plain row: activeTime = an empty object':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | plain row: activeTime removed':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | plain row: modelLabel = null':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel = undefined':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel = true':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel = 0':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel = -0':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel = -1':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel = 1.5':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel = NaN':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel = Infinity':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel = the empty string': 'accepted dc65eab629d35dc7ab597a2a',
  'parseSessionPresentationRow | plain row: modelLabel = "x"': 'accepted e40a6c40fa42eaa69b3dc875',
  'parseSessionPresentationRow | plain row: modelLabel = " padded "': 'accepted 87147df39f3f45d05edf1f38',
  'parseSessionPresentationRow | plain row: modelLabel = an empty array':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel = an empty object':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelLabel removed':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | plain row: modelKey = null':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey = undefined':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey = true':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey = 0':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey = -0':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey = -1':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey = 1.5':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey = NaN':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey = Infinity':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey = the empty string': 'accepted 546bff1457175da4eb743fbb',
  'parseSessionPresentationRow | plain row: modelKey = "x"': 'accepted 776d4eaca714b4acb06ece57',
  'parseSessionPresentationRow | plain row: modelKey = " padded "': 'accepted e324b7446554aa4675f09a39',
  'parseSessionPresentationRow | plain row: modelKey = an empty array':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey = an empty object':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: modelKey removed':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = null':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = undefined':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = true':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = 0':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = -0':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = -1':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = 1.5':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = NaN':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = Infinity':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = the empty string': 'accepted 28f49f304dbc9f5971097399',
  'parseSessionPresentationRow | plain row: projectLabel = "x"': 'accepted 68939a82e00b20dc54bc951a',
  'parseSessionPresentationRow | plain row: projectLabel = " padded "': 'accepted 7b2b793b97f0febf290f38f5',
  'parseSessionPresentationRow | plain row: projectLabel = an empty array':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel = an empty object':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectLabel removed':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | plain row: projectKey = null':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey = undefined':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey = true':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey = 0':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey = -0':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey = -1':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey = 1.5':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey = NaN':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey = Infinity':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey = the empty string': 'accepted 2be4ecc15de72c1c1c3b68bc',
  'parseSessionPresentationRow | plain row: projectKey = "x"': 'accepted 11b66bfacaa44cd43a94ccee',
  'parseSessionPresentationRow | plain row: projectKey = " padded "': 'accepted eb091fdf19c20bf554b400dd',
  'parseSessionPresentationRow | plain row: projectKey = an empty array':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey = an empty object':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: projectKey removed':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = null':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = undefined':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = true':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = 0':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = -0':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = -1':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = 1.5':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = NaN':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = Infinity':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = the empty string': 'accepted 525a4251251379811de10d3b',
  'parseSessionPresentationRow | plain row: providerDisplay = "x"': 'accepted 44412612b120c385f3742634',
  'parseSessionPresentationRow | plain row: providerDisplay = " padded "': 'accepted 6270e9bb24b5f6d6ad959ef1',
  'parseSessionPresentationRow | plain row: providerDisplay = an empty array':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay = an empty object':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: providerDisplay removed':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | plain row: rowId = null':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = undefined':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = true':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = 0':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = -0':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = -1':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = 1.5':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = NaN':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = Infinity':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = the empty string':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = "x"': 'accepted 6aadbb025c382dc564b52233',
  'parseSessionPresentationRow | plain row: rowId = " padded "': 'accepted 80e4c5a8395b25a6c74e4a5d',
  'parseSessionPresentationRow | plain row: rowId = an empty array':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId = an empty object':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: rowId removed':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | plain row: searchText = null':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText = undefined':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText = true':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText = 0':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText = -0':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText = -1':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText = 1.5':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText = NaN':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText = Infinity':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText = the empty string': 'accepted 263d5ebac1c1dbc81626a658',
  'parseSessionPresentationRow | plain row: searchText = "x"': 'accepted 3cd2d59da301182296ea59cc',
  'parseSessionPresentationRow | plain row: searchText = " padded "': 'accepted 5e14196e91242559a80b8fd7',
  'parseSessionPresentationRow | plain row: searchText = an empty array':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText = an empty object':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: searchText removed':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | plain row: sortDate = null':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | plain row: sortDate = undefined':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | plain row: sortDate = true':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | plain row: sortDate = 0': 'accepted c020a2910dd339925553459e',
  'parseSessionPresentationRow | plain row: sortDate = -0': 'accepted 497157e7cac57d3b8a73df0e',
  'parseSessionPresentationRow | plain row: sortDate = -1': 'accepted fb651b48c0bbf929f5f1c2b7',
  'parseSessionPresentationRow | plain row: sortDate = 1.5': 'accepted 5bdcf19117b16d46424a0cf0',
  'parseSessionPresentationRow | plain row: sortDate = NaN':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | plain row: sortDate = Infinity':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | plain row: sortDate = MAX_SAFE_INTEGER + 1': 'accepted d1fa86b904d1d56bf102a5e7',
  'parseSessionPresentationRow | plain row: sortDate = the empty string':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | plain row: sortDate = "x"':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | plain row: sortDate = " padded "':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | plain row: sortDate = an empty array':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | plain row: sortDate = an empty object':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | plain row: sortDate removed':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | plain row: sortHarness = null':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness = undefined':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness = true':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness = 0':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness = -0':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness = -1':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness = 1.5':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness = NaN':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness = Infinity':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness = the empty string': 'accepted 0d60b6c44d87cdc98f7873d5',
  'parseSessionPresentationRow | plain row: sortHarness = "x"': 'accepted 73c5141a30303d46ca567e83',
  'parseSessionPresentationRow | plain row: sortHarness = " padded "': 'accepted fe4838dcd99d4e1fbe3ed743',
  'parseSessionPresentationRow | plain row: sortHarness = an empty array':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness = an empty object':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortHarness removed':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = null':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = undefined':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = true':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = 0':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = -0':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = -1':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = 1.5':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = NaN':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = Infinity':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = the empty string': 'accepted 071dc557b6eca190ac79b7b1',
  'parseSessionPresentationRow | plain row: sortMachine = "x"': 'accepted 8a559e44c10ec044f949a387',
  'parseSessionPresentationRow | plain row: sortMachine = " padded "': 'accepted 4f05521a89974fcea8eb23cb',
  'parseSessionPresentationRow | plain row: sortMachine = an empty array':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine = an empty object':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortMachine removed':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | plain row: sortModel = null':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel = undefined':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel = true':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel = 0':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel = -0':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel = -1':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel = 1.5':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel = NaN':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel = Infinity':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel = the empty string': 'accepted ce917d5d2052493cbf3c19d3',
  'parseSessionPresentationRow | plain row: sortModel = "x"': 'accepted 0046ca1f8d2b8c13b4676a76',
  'parseSessionPresentationRow | plain row: sortModel = " padded "': 'accepted 7bf44af4889a4bcfb2132446',
  'parseSessionPresentationRow | plain row: sortModel = an empty array':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel = an empty object':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortModel removed':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | plain row: sortProject = null':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject = undefined':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject = true':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject = 0':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject = -0':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject = -1':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject = 1.5':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject = NaN':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject = Infinity':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject = the empty string': 'accepted b9c115b062431bf20dc887ab',
  'parseSessionPresentationRow | plain row: sortProject = "x"': 'accepted 16b36b7ac84905b44a10cecc',
  'parseSessionPresentationRow | plain row: sortProject = " padded "': 'accepted f3ef2e093603228570311291',
  'parseSessionPresentationRow | plain row: sortProject = an empty array':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject = an empty object':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProject removed':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = null':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = undefined':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = true':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = 0':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = -0':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = -1':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = 1.5':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = NaN':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = Infinity':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = the empty string': 'accepted c5409995bdc2f32a4d95bde7',
  'parseSessionPresentationRow | plain row: sortProvider = "x"': 'accepted ebfaccac601fcbea8384f16c',
  'parseSessionPresentationRow | plain row: sortProvider = " padded "': 'accepted dd691a7f759b33ac560f39d1',
  'parseSessionPresentationRow | plain row: sortProvider = an empty array':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider = an empty object':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortProvider removed':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | plain row: sortSession = null':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession = undefined':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession = true':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession = 0':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession = -0':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession = -1':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession = 1.5':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession = NaN':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession = Infinity':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession = the empty string': 'accepted a6312ab759100184d24ef4be',
  'parseSessionPresentationRow | plain row: sortSession = "x"': 'accepted 65a1042fdbeaed36e6ce07f5',
  'parseSessionPresentationRow | plain row: sortSession = " padded "': 'accepted 3ac6073241f02d663a1135b8',
  'parseSessionPresentationRow | plain row: sortSession = an empty array':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession = an empty object':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | plain row: sortSession removed':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: (root) = null':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = undefined':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = true':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = 0':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = -0':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = -1':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = 1.5':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = NaN':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = Infinity':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = the empty string':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = "x"':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = " padded "':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = an empty array':
    'refused SessionQueryValidationError: row must be an object',
  'parseSessionPresentationRow | campaign row: (root) = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: (root) + unknown key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: (root) + own __proto__ key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null': 'accepted 7389a784c749a2731fa847e3',
  'parseSessionPresentationRow | campaign row: activeDate = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = 0': 'accepted c65eddf264812990ffccce9a',
  'parseSessionPresentationRow | campaign row: calls = -0': 'accepted 97ae55184f7869970e3f878a',
  'parseSessionPresentationRow | campaign row: calls = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null': 'accepted 80576f9c3b3b2fe396bd23fe',
  'parseSessionPresentationRow | campaign row: costActual = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = 0': 'accepted ddc363d465fc4777b40ae750',
  'parseSessionPresentationRow | campaign row: costActual = -0': 'accepted 772aed15a86b8f2d2e5d6cc3',
  'parseSessionPresentationRow | campaign row: costActual = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = 1.5': 'accepted b4b0c2b591771ef6d05c0063',
  'parseSessionPresentationRow | campaign row: costActual = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = MAX_SAFE_INTEGER + 1': 'accepted 3a62f92efe66fe02e878e83c',
  'parseSessionPresentationRow | campaign row: costActual = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox = 0':
    'refused SessionQueryValidationError: row.priceMeasurement must match the campaign API value',
  'parseSessionPresentationRow | campaign row: costApprox = -0':
    'refused SessionQueryValidationError: row.priceMeasurement must match the campaign API value',
  'parseSessionPresentationRow | campaign row: costApprox = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox = 1.5':
    'refused SessionQueryValidationError: row.priceMeasurement must match the campaign API value',
  'parseSessionPresentationRow | campaign row: costApprox = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.priceMeasurement must match the campaign API value',
  'parseSessionPresentationRow | campaign row: costApprox = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costApprox removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costKnown removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = null': 'accepted f7c9488d75b81c71038c3fcb',
  'parseSessionPresentationRow | campaign row: date = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: date removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: durationMs = null': 'accepted 1d441a4b0f7a9bcb9966ae23',
  'parseSessionPresentationRow | campaign row: durationMs = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: durationMs = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: durationMs = 0': 'accepted 8e705eeda1a30be126c87dfb',
  'parseSessionPresentationRow | campaign row: durationMs = -0': 'accepted 6441fd7a05893cad033447fe',
  'parseSessionPresentationRow | campaign row: durationMs = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: durationMs = 1.5': 'accepted 33bd66821c35e98b9b840eb2',
  'parseSessionPresentationRow | campaign row: durationMs = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: durationMs = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: durationMs = MAX_SAFE_INTEGER + 1': 'accepted e4f30e594b6c6b754dafdda7',
  'parseSessionPresentationRow | campaign row: durationMs = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: durationMs = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: durationMs = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: durationMs = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: durationMs = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: durationMs removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = null': 'accepted 2cabf49e71296820cba2ae92',
  'parseSessionPresentationRow | campaign row: endDate = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: endDate removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = 0': 'accepted 398a209daa51ae92526ab69f',
  'parseSessionPresentationRow | campaign row: freshTokens = -0': 'accepted b22056b112018b13fc74343e',
  'parseSessionPresentationRow | campaign row: freshTokens = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: freshTokens removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = the empty string': 'accepted 6d70ef681798c609eb380820',
  'parseSessionPresentationRow | campaign row: harness = "x"': 'accepted 7025f6728d57766be04cac75',
  'parseSessionPresentationRow | campaign row: harness = " padded "': 'accepted f457d595c66239ad9175061a',
  'parseSessionPresentationRow | campaign row: harness = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: harness removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = null': 'accepted 6dca4e7e886a6c1b23779575',
  'parseSessionPresentationRow | campaign row: lineDelta = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = 0': 'accepted 8e31cc4b5a49af9f10cbf1df',
  'parseSessionPresentationRow | campaign row: lineDelta = -0': 'accepted 304d63d31570311d6d7ea1dd',
  'parseSessionPresentationRow | campaign row: lineDelta = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: lineDelta removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = null': 'accepted 81822a3ba8ffe24a956ef9eb',
  'parseSessionPresentationRow | campaign row: linesAdded = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = 0': 'accepted 56727d310e60da422e0a6254',
  'parseSessionPresentationRow | campaign row: linesAdded = -0': 'accepted 04f377aba65b3021bf06b7e5',
  'parseSessionPresentationRow | campaign row: linesAdded = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesAdded removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = null': 'accepted ece1ed83e1e2eb61007425e6',
  'parseSessionPresentationRow | campaign row: linesDeleted = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = 0': 'accepted 71778f4f1940754b120a2dd1',
  'parseSessionPresentationRow | campaign row: linesDeleted = -0': 'accepted 211d14c01a0c40a50f79bb64',
  'parseSessionPresentationRow | campaign row: linesDeleted = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: linesDeleted removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = "x"': 'accepted 9fe40675935f9de170c1e193',
  'parseSessionPresentationRow | campaign row: model = " padded "': 'accepted 6b29d328e39f6ec686639ea0',
  'parseSessionPresentationRow | campaign row: model = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: model removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = the empty string': 'accepted a784f47b9d5ae2d643289b73',
  'parseSessionPresentationRow | campaign row: name = "x"': 'accepted 86cbba384e891dde5b0e9483',
  'parseSessionPresentationRow | campaign row: name = " padded "': 'accepted 1f89ee0c3e6e970290f71386',
  'parseSessionPresentationRow | campaign row: name = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: name removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = the empty string': 'accepted e2f166c86b9c75b1b0b4e20b',
  'parseSessionPresentationRow | campaign row: project = "x"': 'accepted 3d029e8c100f7953b261022d',
  'parseSessionPresentationRow | campaign row: project = " padded "': 'accepted a444bb137abdbe9a39847c45',
  'parseSessionPresentationRow | campaign row: project = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: project removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = the empty string': 'accepted c525e33424ef19d0bdd0f6f8',
  'parseSessionPresentationRow | campaign row: provider = "x"': 'accepted 287aac66f6fa791f48630c56',
  'parseSessionPresentationRow | campaign row: provider = " padded "': 'accepted f91f64dfef13e1028e2f4799',
  'parseSessionPresentationRow | campaign row: provider = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: provider removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = the empty string': 'accepted 7435f9a11fc63e5dfcb1399d',
  'parseSessionPresentationRow | campaign row: sessionLabel = "x"': 'accepted b8092ff70a59e3124db8fba9',
  'parseSessionPresentationRow | campaign row: sessionLabel = " padded "': 'accepted aab089452706b3ea63f11049',
  'parseSessionPresentationRow | campaign row: sessionLabel = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: sessionLabel removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = 0': 'accepted 0a9ee066145c2e823cb01340',
  'parseSessionPresentationRow | campaign row: tokCr = -0': 'accepted 8aaa55cc579ef82adb875ee2',
  'parseSessionPresentationRow | campaign row: tokCr = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCr removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = 0': 'accepted 08f7005d751c752e671b9be6',
  'parseSessionPresentationRow | campaign row: tokCw = -0': 'accepted 87f8da7b92d34e8e56b0fae1',
  'parseSessionPresentationRow | campaign row: tokCw = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokCw removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = 0': 'accepted bcb98ee694114b7f4ee9cc77',
  'parseSessionPresentationRow | campaign row: tokIn = -0': 'accepted 0857106ae2fcecaf2d9d2418',
  'parseSessionPresentationRow | campaign row: tokIn = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokIn removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = 0': 'accepted 0479e1b1c1a4ba3fc132e419',
  'parseSessionPresentationRow | campaign row: tokOut = -0': 'accepted aaa694652f8c425864de7271',
  'parseSessionPresentationRow | campaign row: tokOut = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokOut removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = 0': 'accepted 63b8bf9aa47046f5694f8968',
  'parseSessionPresentationRow | campaign row: tokenTotal = -0': 'accepted dcf8afaabe817a359d2aa257',
  'parseSessionPresentationRow | campaign row: tokenTotal = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tokenTotal removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = 0': 'accepted 5e2236fbe4ed2d4ce70bd1b4',
  'parseSessionPresentationRow | campaign row: tools = -0': 'accepted 878115c40780405deb665a34',
  'parseSessionPresentationRow | campaign row: tools = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: tools removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = undefined':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = 0': 'accepted 41d9b9840e8f34420fda3dae',
  'parseSessionPresentationRow | campaign row: turns = -0': 'accepted e2a2d43358f45487e024d066',
  'parseSessionPresentationRow | campaign row: turns = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: turns removed':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = undefined': 'accepted 4f2f2c7a6513aae564110942',
  'parseSessionPresentationRow | campaign row: source = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source removed': 'accepted 860b2a2293ba38542c3a2048',
  'parseSessionPresentationRow | campaign row: source + unknown key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: source + own __proto__ key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeTime = null': 'accepted 45ddc108b75821fee353f413',
  'parseSessionPresentationRow | campaign row: activeTime = undefined':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | campaign row: activeTime = true':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | campaign row: activeTime = 0': 'accepted 46bcb661b67ef6cd01a46487',
  'parseSessionPresentationRow | campaign row: activeTime = -0': 'accepted aceea56362d205fe8793fde7',
  'parseSessionPresentationRow | campaign row: activeTime = -1': 'accepted c1a25599fa2308772b4a2359',
  'parseSessionPresentationRow | campaign row: activeTime = 1.5': 'accepted dc19a2be73baed831adf7718',
  'parseSessionPresentationRow | campaign row: activeTime = NaN':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | campaign row: activeTime = Infinity':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | campaign row: activeTime = MAX_SAFE_INTEGER + 1': 'accepted ea6d9b3273e9cf8ae1e5141a',
  'parseSessionPresentationRow | campaign row: activeTime = the empty string':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | campaign row: activeTime = "x"':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | campaign row: activeTime = " padded "':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | campaign row: activeTime = an empty array':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | campaign row: activeTime = an empty object':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | campaign row: activeTime removed':
    'refused SessionQueryValidationError: row.activeTime must be a finite number or null',
  'parseSessionPresentationRow | campaign row: modelLabel = null':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel = undefined':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel = true':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel = 0':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel = -0':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel = -1':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel = 1.5':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel = NaN':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel = Infinity':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel = the empty string': 'accepted 8311b31a8c23c478bddd87ee',
  'parseSessionPresentationRow | campaign row: modelLabel = "x"': 'accepted 71daa9d9bd7eb54473f6864e',
  'parseSessionPresentationRow | campaign row: modelLabel = " padded "': 'accepted 2428654176dcc8b1a25a5459',
  'parseSessionPresentationRow | campaign row: modelLabel = an empty array':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel = an empty object':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelLabel removed':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = null':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = undefined':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = true':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = 0':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = -0':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = -1':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = 1.5':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = NaN':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = Infinity':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = the empty string': 'accepted f7105f475b5539b15f1e9983',
  'parseSessionPresentationRow | campaign row: modelKey = "x"': 'accepted e5188ea225afa97460f8343d',
  'parseSessionPresentationRow | campaign row: modelKey = " padded "': 'accepted af484b179965ab4746c979b4',
  'parseSessionPresentationRow | campaign row: modelKey = an empty array':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey = an empty object':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: modelKey removed':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = null':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = undefined':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = true':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = 0':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = -0':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = -1':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = 1.5':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = NaN':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = Infinity':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = the empty string': 'accepted 826cccf73d233d518c93d8c5',
  'parseSessionPresentationRow | campaign row: projectLabel = "x"': 'accepted 43709d1e0b21b5261d6e3978',
  'parseSessionPresentationRow | campaign row: projectLabel = " padded "': 'accepted 05deac8bd2eac36a47ae03a3',
  'parseSessionPresentationRow | campaign row: projectLabel = an empty array':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel = an empty object':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectLabel removed':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = null':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = undefined':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = true':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = 0':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = -0':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = -1':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = 1.5':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = NaN':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = Infinity':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = the empty string': 'accepted 6eeb511abba298c17dabe3e0',
  'parseSessionPresentationRow | campaign row: projectKey = "x"': 'accepted 02c139a3c6374c772d855f61',
  'parseSessionPresentationRow | campaign row: projectKey = " padded "': 'accepted f3fbdcb0f39aa67871a5ef5f',
  'parseSessionPresentationRow | campaign row: projectKey = an empty array':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey = an empty object':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: projectKey removed':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = null':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = undefined':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = true':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = 0':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = -0':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = -1':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = 1.5':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = NaN':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = Infinity':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = the empty string': 'accepted 9d23294b9e43ab5e690bc023',
  'parseSessionPresentationRow | campaign row: providerDisplay = "x"': 'accepted 7b6fd3e8b0ae94feb9e3203f',
  'parseSessionPresentationRow | campaign row: providerDisplay = " padded "': 'accepted 96ff88a726b73f7fb1eaf0c5',
  'parseSessionPresentationRow | campaign row: providerDisplay = an empty array':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay = an empty object':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: providerDisplay removed':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: rowId = null':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = undefined':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = true':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = 0':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = -0':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = -1':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = 1.5':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = NaN':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = Infinity':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = the empty string':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = "x"': 'accepted 78a36bead732a50cd0c46eea',
  'parseSessionPresentationRow | campaign row: rowId = " padded "': 'accepted cf05c39d17286a67371b25fc',
  'parseSessionPresentationRow | campaign row: rowId = an empty array':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId = an empty object':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: rowId removed':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: searchText = null':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText = undefined':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText = true':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText = 0':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText = -0':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText = -1':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText = 1.5':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText = NaN':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText = Infinity':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText = the empty string': 'accepted de5eda84351315a87f382cde',
  'parseSessionPresentationRow | campaign row: searchText = "x"': 'accepted 98d791407aa349b165069f9a',
  'parseSessionPresentationRow | campaign row: searchText = " padded "': 'accepted 9af728e73902a0d45fda9314',
  'parseSessionPresentationRow | campaign row: searchText = an empty array':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText = an empty object':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: searchText removed':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: sortDate = null':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: sortDate = undefined':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: sortDate = true':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: sortDate = 0': 'accepted f361f7ed09fde01fc81c0537',
  'parseSessionPresentationRow | campaign row: sortDate = -0': 'accepted 2032b960eb835105ce671bcb',
  'parseSessionPresentationRow | campaign row: sortDate = -1': 'accepted b072db2fd29b6e4625381528',
  'parseSessionPresentationRow | campaign row: sortDate = 1.5': 'accepted c1084b9e47d2cf0b8420aa37',
  'parseSessionPresentationRow | campaign row: sortDate = NaN':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: sortDate = Infinity':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: sortDate = MAX_SAFE_INTEGER + 1': 'accepted 933d8ef4b26f85a4c9606734',
  'parseSessionPresentationRow | campaign row: sortDate = the empty string':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: sortDate = "x"':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: sortDate = " padded "':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: sortDate = an empty array':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: sortDate = an empty object':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: sortDate removed':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: sortHarness = null':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness = undefined':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness = true':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness = 0':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness = -0':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness = -1':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness = 1.5':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness = NaN':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness = Infinity':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness = the empty string': 'accepted 1625f90333077afffdd2f03a',
  'parseSessionPresentationRow | campaign row: sortHarness = "x"': 'accepted 3abb92fd281b7318a52468df',
  'parseSessionPresentationRow | campaign row: sortHarness = " padded "': 'accepted 40deec5c25a6576b7b735df6',
  'parseSessionPresentationRow | campaign row: sortHarness = an empty array':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness = an empty object':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortHarness removed':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = null':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = undefined':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = true':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = 0':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = -0':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = -1':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = 1.5':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = NaN':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = Infinity':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = the empty string': 'accepted 6898c5096145ee89855cac3e',
  'parseSessionPresentationRow | campaign row: sortMachine = "x"': 'accepted b3e9c6540233d3c2d22976de',
  'parseSessionPresentationRow | campaign row: sortMachine = " padded "': 'accepted 0d6fc51ef2e5086b0a991cf6',
  'parseSessionPresentationRow | campaign row: sortMachine = an empty array':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine = an empty object':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortMachine removed':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = null':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = undefined':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = true':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = 0':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = -0':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = -1':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = 1.5':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = NaN':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = Infinity':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = the empty string': 'accepted 0196a03c7c5a982ebb300c7c',
  'parseSessionPresentationRow | campaign row: sortModel = "x"': 'accepted 38f314fbe3b11fbe0f7186eb',
  'parseSessionPresentationRow | campaign row: sortModel = " padded "': 'accepted 67127fac108be5dcff3745b3',
  'parseSessionPresentationRow | campaign row: sortModel = an empty array':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel = an empty object':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortModel removed':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = null':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = undefined':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = true':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = 0':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = -0':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = -1':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = 1.5':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = NaN':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = Infinity':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = the empty string': 'accepted d74c7751178fd588bf2b2937',
  'parseSessionPresentationRow | campaign row: sortProject = "x"': 'accepted 1f1c34b68f20841e179dd114',
  'parseSessionPresentationRow | campaign row: sortProject = " padded "': 'accepted d1837ed83451354223171088',
  'parseSessionPresentationRow | campaign row: sortProject = an empty array':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject = an empty object':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProject removed':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = null':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = undefined':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = true':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = 0':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = -0':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = -1':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = 1.5':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = NaN':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = Infinity':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = the empty string': 'accepted 4e46871537a881063c7afb10',
  'parseSessionPresentationRow | campaign row: sortProvider = "x"': 'accepted ed140d30148b5580be6ecbfa',
  'parseSessionPresentationRow | campaign row: sortProvider = " padded "': 'accepted 815e5a36f563a339f0a161a5',
  'parseSessionPresentationRow | campaign row: sortProvider = an empty array':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider = an empty object':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortProvider removed':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = null':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = undefined':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = true':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = 0':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = -0':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = -1':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = 1.5':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = NaN':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = Infinity':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = the empty string': 'accepted 75fe0155a6cdfb7221e1e8d4',
  'parseSessionPresentationRow | campaign row: sortSession = "x"': 'accepted 4f14fbced7ca90b91d4d893c',
  'parseSessionPresentationRow | campaign row: sortSession = " padded "': 'accepted fa9b227cac0991e98d974df7',
  'parseSessionPresentationRow | campaign row: sortSession = an empty array':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession = an empty object':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: sortSession removed':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: ambiguous = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = undefined': 'accepted 063283377562f9cb96617019',
  'parseSessionPresentationRow | campaign row: ambiguous = true': 'accepted 8fd3147a0bc56630294763c2',
  'parseSessionPresentationRow | campaign row: ambiguous = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: ambiguous removed': 'accepted 0b19ddc9aa1d4de7c52f4d2c',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = null':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = undefined':
    'accepted 7c35680fd5b2b5a2a1a557e8',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = true':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = -0': 'accepted 3dbfc88bcb8a474b602c5432',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = -1':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = 1.5':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = NaN':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = Infinity':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = the empty string':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = "x"':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = " padded "':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = an empty array':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount = an empty object':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierCount removed': 'accepted 1cebdea8bb085fc17a4bff5a',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = null':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = undefined':
    'accepted f1b59da90652c49e8316b874',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = true':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = -0': 'accepted b224e0c5a0055afd6a6252d4',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = -1':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = 1.5':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = NaN':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = Infinity':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = the empty string':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = "x"':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = " padded "':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = an empty array':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens = an empty object':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignClassifierFreshTokens removed':
    'accepted a1d000f833bf048be0436380',
  'parseSessionPresentationRow | campaign row: campaignKey = null':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = undefined':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | campaign row: campaignKey = true':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = 0':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = -0':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = -1':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = 1.5':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = NaN':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = Infinity':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = the empty string':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = "x"': 'accepted 44ca09c50bd719a44efe0c9a',
  'parseSessionPresentationRow | campaign row: campaignKey = " padded "':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = an empty array':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey = an empty object':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: campaignKey removed':
    'refused SessionQueryValidationError: row contains inconsistent serialized usage totals',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = null':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = undefined': 'accepted 4f7146ba2846fd076b1a0126',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = true':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = 0': 'accepted f32d882992f1b4104b99cd06',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = -0': 'accepted 58b5f969dac2bd28a043f78d',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = -1':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = 1.5':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = NaN':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = Infinity':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = the empty string':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = "x"':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = " padded "':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = an empty array':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount = an empty object':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignTotalCount removed': 'accepted b1b693fc9cb35af307f966df',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = null':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = undefined': 'accepted 7e5797854185159a660a6f9a',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = true':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = 0': 'accepted 82327e7946ab5b5c6463338a',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = -0': 'accepted a4971c310dbbab06a5fab9a1',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = -1':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = 1.5':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = NaN':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = Infinity':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = the empty string':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = "x"':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = " padded "':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = an empty array':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount = an empty object':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: campaignVisibleCount removed': 'accepted fe44df3d0b0d2e0f292eac94',
  'parseSessionPresentationRow | campaign row: partial = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = undefined': 'accepted 10865cbef4d55cc95b410ba8',
  'parseSessionPresentationRow | campaign row: partial = true': 'accepted 07b0959d826bd5c00eba32fb',
  'parseSessionPresentationRow | campaign row: partial = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: partial removed': 'accepted 985cb576e8563f96870d7deb',
  'parseSessionPresentationRow | campaign row: priceMeasurement = null':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = undefined':
    'refused SessionQueryValidationError: row.priceMeasurement is required for campaign rows',
  'parseSessionPresentationRow | campaign row: priceMeasurement = true':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = 0':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = -0':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = -1':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = 1.5':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = NaN':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = Infinity':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = the empty string':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = "x"':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = " padded "':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = an empty array':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement = an empty object':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement removed':
    'refused SessionQueryValidationError: row.priceMeasurement is required for campaign rows',
  'parseSessionPresentationRow | campaign row: priceMeasurement + unknown key':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: priceMeasurement + own __proto__ key':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = undefined': 'accepted c4c013e0a88dc98714b72259',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = -0': 'accepted 2aa7539230655c96c9e3cb37',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkCommandCount removed': 'accepted a7bead6060a75312bdcbbb8a',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = undefined': 'accepted 687b68541a680a0ae517532a',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = -0': 'accepted 0c87c294fe61ca229143e8a0',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkInputTokens removed': 'accepted 5872742360aba73c2d0eb11d',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = undefined': 'accepted b8f49ca04b9fe0b9c310b4cf',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = -0': 'accepted 1f2bc61c3e04b06ea687d0b9',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkOutputTokens removed': 'accepted a2fde72e2e962b87584da36c',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = undefined': 'accepted 150d97ed03dca69fa322c903',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = true':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = -0': 'accepted 87c9e69d9a94fe48bd42e57f',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: rtkSavedTokens removed': 'accepted 80807cca22cc1bb5c8cd7997',
  'parseSessionPresentationRow | campaign row: usageUnavailable = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = undefined': 'accepted d23c90a5128631c17b0f633b',
  'parseSessionPresentationRow | campaign row: usageUnavailable = true': 'accepted 6d25361d9c0a74e5ffc228db',
  'parseSessionPresentationRow | campaign row: usageUnavailable = 0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = -0':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = -1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = 1.5':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = NaN':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = Infinity':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = the empty string':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = "x"':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = " padded "':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = an empty array':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable = an empty object':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: usageUnavailable removed': 'accepted 265ffadb3a096add29f5e708',
  'parseSessionPresentationRow | campaign row: activeDate = null and calls = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and costActual = null':
    'accepted af81c9dc04dd31b60e674648',
  'parseSessionPresentationRow | campaign row: activeDate = null and costApprox = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and costKnown = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and date = null': 'accepted 7831cb38ee12f465006a066c',
  'parseSessionPresentationRow | campaign row: activeDate = null and durationMs = null':
    'accepted 7653931b010feb12c1ccf192',
  'parseSessionPresentationRow | campaign row: activeDate = null and endDate = null':
    'accepted 7aea6c3a0eedbff9e397d72d',
  'parseSessionPresentationRow | campaign row: activeDate = null and freshTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and harness = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and lineDelta = null':
    'accepted 7a4fbad7c7e5c3b87459a39a',
  'parseSessionPresentationRow | campaign row: activeDate = null and linesAdded = null':
    'accepted 0d9df649a17f45d3139abb63',
  'parseSessionPresentationRow | campaign row: activeDate = null and linesDeleted = null':
    'accepted a7e73b1b4cf5a5a71dd36c6e',
  'parseSessionPresentationRow | campaign row: activeDate = null and model = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and name = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and project = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and provider = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and sessionLabel = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and tokCr = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and tokCw = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and tokIn = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and tokOut = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and tokenTotal = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and tools = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and turns = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and source = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and source + unknown key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and activeTime = null':
    'accepted b5b71ed19c6ceb61f486dcc0',
  'parseSessionPresentationRow | campaign row: activeDate = null and modelLabel = null':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and modelKey = null':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and projectLabel = null':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and projectKey = null':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and providerDisplay = null':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and rowId = null':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and searchText = null':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and sortDate = null':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: activeDate = null and sortHarness = null':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and sortMachine = null':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and sortModel = null':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and sortProject = null':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and sortProvider = null':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and sortSession = null':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: activeDate = null and ambiguous = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and campaignClassifierCount = null':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: activeDate = null and campaignClassifierFreshTokens = null':
    'refused SessionQueryValidationError: row.campaignClassifierFreshTokens must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: activeDate = null and campaignKey = null':
    'refused SessionQueryValidationError: row.campaignKey must be a non-empty trimmed string',
  'parseSessionPresentationRow | campaign row: activeDate = null and campaignTotalCount = null':
    'refused SessionQueryValidationError: row.campaignTotalCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: activeDate = null and campaignVisibleCount = null':
    'refused SessionQueryValidationError: row.campaignVisibleCount must be a non-negative safe integer',
  'parseSessionPresentationRow | campaign row: activeDate = null and partial = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and priceMeasurement = null':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: activeDate = null and priceMeasurement + unknown key':
    'refused SessionQueryValidationError: row.priceMeasurement is invalid',
  'parseSessionPresentationRow | campaign row: activeDate = null and rtkCommandCount = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and rtkInputTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and rtkOutputTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and rtkSavedTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: activeDate = null and usageUnavailable = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and costActual = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and costApprox = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and costKnown = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and date = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and durationMs = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and endDate = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and freshTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and harness = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and lineDelta = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and linesAdded = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and linesDeleted = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and model = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and name = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and project = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and provider = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and sessionLabel = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and tokCr = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and tokCw = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and tokIn = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and tokOut = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and tokenTotal = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and tools = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and turns = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and source = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and source + unknown key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and activeTime = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and modelLabel = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and modelKey = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and projectLabel = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and projectKey = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and providerDisplay = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and rowId = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and searchText = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and sortDate = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and sortHarness = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and sortMachine = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and sortModel = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and sortProject = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and sortProvider = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and sortSession = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and ambiguous = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and campaignClassifierCount = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and campaignClassifierFreshTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and campaignKey = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and campaignTotalCount = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and campaignVisibleCount = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and partial = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and priceMeasurement = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and priceMeasurement + unknown key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and rtkCommandCount = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and rtkInputTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and rtkOutputTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and rtkSavedTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: calls = null and usageUnavailable = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and costApprox = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and costKnown = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and date = null': 'accepted 6e64a348105ff402a41f01d0',
  'parseSessionPresentationRow | campaign row: costActual = null and durationMs = null':
    'accepted 7af36f5299c8266c48e330aa',
  'parseSessionPresentationRow | campaign row: costActual = null and endDate = null':
    'accepted 516e58dc69627adbba3bac94',
  'parseSessionPresentationRow | campaign row: costActual = null and freshTokens = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and harness = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and lineDelta = null':
    'accepted 44cce84f6f8b0e66b4e15838',
  'parseSessionPresentationRow | campaign row: costActual = null and linesAdded = null':
    'accepted 784109619d325470fdb2e979',
  'parseSessionPresentationRow | campaign row: costActual = null and linesDeleted = null':
    'accepted b1d8611379f389e6a568ef28',
  'parseSessionPresentationRow | campaign row: costActual = null and model = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and name = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and project = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and provider = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and sessionLabel = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and tokCr = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and tokCw = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and tokIn = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and tokOut = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and tokenTotal = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and tools = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and turns = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and source = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and source + unknown key':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and activeTime = null':
    'accepted c54189a1c463b18b6033dbba',
  'parseSessionPresentationRow | campaign row: costActual = null and modelLabel = null':
    'refused SessionQueryValidationError: row.modelLabel must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and modelKey = null':
    'refused SessionQueryValidationError: row.modelKey must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and projectLabel = null':
    'refused SessionQueryValidationError: row.projectLabel must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and projectKey = null':
    'refused SessionQueryValidationError: row.projectKey must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and providerDisplay = null':
    'refused SessionQueryValidationError: row.providerDisplay must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and rowId = null':
    'refused SessionQueryValidationError: row.rowId must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and searchText = null':
    'refused SessionQueryValidationError: row.searchText must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and sortDate = null':
    'refused SessionQueryValidationError: row.sortDate must be a finite number',
  'parseSessionPresentationRow | campaign row: costActual = null and sortHarness = null':
    'refused SessionQueryValidationError: row.sortHarness must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and sortMachine = null':
    'refused SessionQueryValidationError: row.sortMachine must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and sortModel = null':
    'refused SessionQueryValidationError: row.sortModel must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and sortProject = null':
    'refused SessionQueryValidationError: row.sortProject must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and sortProvider = null':
    'refused SessionQueryValidationError: row.sortProvider must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and sortSession = null':
    'refused SessionQueryValidationError: row.sortSession must be a string',
  'parseSessionPresentationRow | campaign row: costActual = null and ambiguous = null':
    'refused SessionQueryValidationError: row contains an invalid serialized usage row',
  'parseSessionPresentationRow | campaign row: costActual = null and campaignClassifierCount = null':
    'refused SessionQueryValidationError: row.campaignClassifierCount must be a non-negative safe integer',
  'parseSessionPageResult | the page': 'accepted fb49ba8ac823a83ad1248825',
  'parseSessionPageResult | an empty page': 'accepted aad6c19d857003d2de10049a',
  'parseSessionPageResult | a page over the page size':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | counts smaller than the page':
    'refused SessionQueryValidationError: session page result counts are smaller than the returned page',
  'parseSessionPageResult | a next cursor': 'accepted cbe43ff4969e060921fbc5ad',
  'parseSessionPageResult | a malformed next cursor':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | a wrong fingerprint':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | a wrong revision':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | a session item':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | a chronology of another count':
    'refused SessionQueryValidationError: session page result.items[0].chronology does not match its campaign member count',
  'parseSessionPageResult | a chronology with an incomplete envelope':
    'refused SessionQueryValidationError: session page result.items[0].chronology contains an incomplete observed envelope',
  'parseSessionPageResult | a chronology reversed':
    'refused SessionQueryValidationError: session page result.items[0].chronology contains a reversed observed envelope',
  'parseSessionPageResult | a chronology with a bound outside':
    'refused SessionQueryValidationError: session page result.items[0].chronology contains a timestamp outside the observed envelope',
  'parseSessionPageResult | a chronology without bounds':
    'refused SessionQueryValidationError: session page result.items[0].chronology contains observed bounds unsupported by its timestamps',
  'parseSessionPageResult | a chronology with more timed members':
    'refused SessionQueryValidationError: session page result.items[0].chronology contains inconsistent member counts',
  'parseSessionPageResult | a chronology with no member':
    'refused SessionQueryValidationError: session page result.items[0].chronology contains inconsistent member counts',
  'parseSessionPageResult | a chronology non-canonical':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | a padded campaign key':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | an oversized page':
    'refused SessionQueryValidationError: session page result exceeds the 2097152-byte limit',
  'parseSessionPageResult | a cyclic page':
    'refused SessionQueryValidationError: session page result must be JSON serializable',
  'parseSessionPageResult | page: (root) = null':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = undefined':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = true':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = 0':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = -0':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = -1':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = 1.5':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = NaN':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = Infinity':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = the empty string':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = "x"':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = " padded "':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = an empty array':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageResult | page: (root) = an empty object':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageResult | page: (root) + unknown key':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageResult | page: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageResult | page: itemCount = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = undefined':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = true':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = 0':
    'refused SessionQueryValidationError: session page result counts are smaller than the returned page',
  'parseSessionPageResult | page: itemCount = -0':
    'refused SessionQueryValidationError: session page result counts are smaller than the returned page',
  'parseSessionPageResult | page: itemCount = -1':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = 1.5':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = NaN':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = Infinity':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = the empty string':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = "x"':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = " padded "':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = an empty array':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = an empty object':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount removed':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageResult | page: items = null':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = undefined':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = true':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = 0':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = -0':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = -1':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = 1.5':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = NaN':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = Infinity':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = the empty string':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = "x"':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = " padded "':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = an empty array': 'accepted 4b5705d208bae6f87958b3ee',
  'parseSessionPageResult | page: items = an empty object':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items removed':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageResult | page: items with a leading hole':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items with its first element repeated':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items.0 = null':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = undefined':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = true':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = 0':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = -0':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = -1':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = 1.5':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = NaN':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = Infinity':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = the empty string':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = "x"':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = " padded "':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = an empty array':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = an empty object':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0 + unknown key':
    'refused SessionQueryValidationError: session page result.items[0] has unknown or missing fields',
  'parseSessionPageResult | page: items.0 + own __proto__ key':
    'refused SessionQueryValidationError: session page result.items[0] has unknown or missing fields',
  'parseSessionPageResult | page: items.0.campaignKey = null':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = undefined':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = true':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = 0':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = -0':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = -1':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = 1.5':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = NaN':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = Infinity':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = the empty string':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = "x"': 'accepted b1114f7123aa769f8a09b0c4',
  'parseSessionPageResult | page: items.0.campaignKey = " padded "':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = an empty array':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = an empty object':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey removed':
    'refused SessionQueryValidationError: session page result.items[0] has unknown or missing fields',
  'parseSessionPageResult | page: items.0.chronology = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = undefined':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = true':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = 0':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = -0':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = -1':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = 1.5':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = NaN':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = Infinity':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = the empty string':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = "x"':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = " padded "':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = an empty array':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = an empty object':
    'refused SessionQueryValidationError: session page result.items[0].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.0.chronology removed':
    'refused SessionQueryValidationError: session page result.items[0] has unknown or missing fields',
  'parseSessionPageResult | page: items.0.chronology + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.0.chronology + own __proto__ key':
    'refused SessionQueryValidationError: session page result.items[0].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.0.chronology.endedAt = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology omits valid interval bounds',
  'parseSessionPageResult | page: items.0.chronology.endedAt = undefined':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = true':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = 0':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = -0':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = -1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = 1.5':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = NaN':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = Infinity':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = the empty string':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = "x"':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = " padded "':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = an empty array':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt = an empty object':
    'refused SessionQueryValidationError: session page result.items[0].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.endedAt removed':
    'refused SessionQueryValidationError: session page result.items[0].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology contains an incomplete observed envelope',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = undefined':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = true':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = 0':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = -0':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = -1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = 1.5':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = NaN':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = Infinity':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = the empty string':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = "x"':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = " padded "':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = an empty array':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom = an empty object':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedFrom removed':
    'refused SessionQueryValidationError: session page result.items[0].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.0.chronology.observedTo = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology contains an incomplete observed envelope',
  'parseSessionPageResult | page: items.0.chronology.observedTo = undefined':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = true':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = 0':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = -0':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = -1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = 1.5':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = NaN':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = Infinity':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = the empty string':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = "x"':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = " padded "':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = an empty array':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo = an empty object':
    'refused SessionQueryValidationError: session page result.items[0].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.observedTo removed':
    'refused SessionQueryValidationError: session page result.items[0].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = undefined':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = true':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = 0':
    'refused SessionQueryValidationError: session page result.items[0].chronology contains inconsistent member counts',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = -0':
    'refused SessionQueryValidationError: session page result.items[0].chronology contains inconsistent member counts',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = -1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = 1.5':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = NaN':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = Infinity':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = the empty string':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = "x"':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = " padded "':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = an empty array':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount = an empty object':
    'refused SessionQueryValidationError: session page result.items[0].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.sessionCount removed':
    'refused SessionQueryValidationError: session page result.items[0].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.0.chronology.startedAt = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology omits valid interval bounds',
  'parseSessionPageResult | page: items.0.chronology.startedAt = undefined':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = true':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = 0':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = -0':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = -1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = 1.5':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = NaN':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = Infinity':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = the empty string':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = "x"':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = " padded "':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = an empty array':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt = an empty object':
    'refused SessionQueryValidationError: session page result.items[0].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.0.chronology.startedAt removed':
    'refused SessionQueryValidationError: session page result.items[0].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = undefined':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = true':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = 0': 'accepted 54abc2c5115e3e9af8848a27',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = -0': 'accepted e3c2b1330a6d7916f579f3fa',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = -1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = 1.5':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = NaN':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = Infinity':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = the empty string':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = "x"':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = " padded "':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = an empty array':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount = an empty object':
    'refused SessionQueryValidationError: session page result.items[0].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology.timedSessionCount removed':
    'refused SessionQueryValidationError: session page result.items[0].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.0.kind = null':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = undefined':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = true':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = 0':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = -0':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = -1':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = 1.5':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = NaN':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = Infinity':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = the empty string':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = "x"':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = " padded "':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = an empty array':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = an empty object':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind removed':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.row = null':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = undefined':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = true':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = 0':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = -0':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = -1':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = 1.5':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = NaN':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = Infinity':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = the empty string':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = "x"':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = " padded "':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = an empty array':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = an empty object':
    'refused SessionQueryValidationError: session page result.items[0].row contains an invalid serialized usage row',
  'parseSessionPageResult | page: items.0.row removed':
    'refused SessionQueryValidationError: session page result.items[0] has unknown or missing fields',
  'parseSessionPageResult | page: items.0.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].row contains an invalid serialized usage row',
  'parseSessionPageResult | page: items.0.row + own __proto__ key':
    'refused SessionQueryValidationError: session page result.items[0].row contains an invalid serialized usage row',
  'parseSessionPageResult | page: items.2 = null':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = undefined':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = true':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = 0':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = -0':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = -1':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = 1.5':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = NaN':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = Infinity':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = the empty string':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = "x"':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = " padded "':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = an empty array':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = an empty object':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2 + unknown key':
    'refused SessionQueryValidationError: session page result.items[2] has unknown or missing fields',
  'parseSessionPageResult | page: items.2 + own __proto__ key':
    'refused SessionQueryValidationError: session page result.items[2] has unknown or missing fields',
  'parseSessionPageResult | page: items.2.campaignKey = null':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = undefined':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = true':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = 0':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = -0':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = -1':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = 1.5':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = NaN':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = Infinity':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = the empty string':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = "x"': 'accepted 587d17072b30e4d8814aa2b9',
  'parseSessionPageResult | page: items.2.campaignKey = " padded "':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = an empty array':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = an empty object':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey removed':
    'refused SessionQueryValidationError: session page result.items[2] has unknown or missing fields',
  'parseSessionPageResult | page: items.2.chronology = null':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = undefined':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = true':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = 0':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = -0':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = -1':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = 1.5':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = NaN':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = Infinity':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = the empty string':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = "x"':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = " padded "':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = an empty array':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = an empty object':
    'refused SessionQueryValidationError: session page result.items[2].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.2.chronology removed':
    'refused SessionQueryValidationError: session page result.items[2] has unknown or missing fields',
  'parseSessionPageResult | page: items.2.chronology + unknown key':
    'refused SessionQueryValidationError: session page result.items[2].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.2.chronology + own __proto__ key':
    'refused SessionQueryValidationError: session page result.items[2].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.2.chronology.endedAt = null':
    'refused SessionQueryValidationError: session page result.items[2].chronology contains observed bounds unsupported by its timestamps',
  'parseSessionPageResult | page: items.2.chronology.endedAt = undefined':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = true':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = 0':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = -0':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = -1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = 1.5':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = NaN':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = Infinity':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = the empty string':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = "x"':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = " padded "':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = an empty array':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt = an empty object':
    'refused SessionQueryValidationError: session page result.items[2].chronology.endedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.endedAt removed':
    'refused SessionQueryValidationError: session page result.items[2].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = null':
    'refused SessionQueryValidationError: session page result.items[2].chronology contains an incomplete observed envelope',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = undefined':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = true':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = 0':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = -0':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = -1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = 1.5':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = NaN':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = Infinity':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = the empty string':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = "x"':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = " padded "':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = an empty array':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom = an empty object':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedFrom must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedFrom removed':
    'refused SessionQueryValidationError: session page result.items[2].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.2.chronology.observedTo = null':
    'refused SessionQueryValidationError: session page result.items[2].chronology contains an incomplete observed envelope',
  'parseSessionPageResult | page: items.2.chronology.observedTo = undefined':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = true':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = 0':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = -0':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = -1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = 1.5':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = NaN':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = Infinity':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = the empty string':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = "x"':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = " padded "':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = an empty array':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo = an empty object':
    'refused SessionQueryValidationError: session page result.items[2].chronology.observedTo must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.observedTo removed':
    'refused SessionQueryValidationError: session page result.items[2].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = null':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = undefined':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = true':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = 0':
    'refused SessionQueryValidationError: session page result.items[2].chronology contains inconsistent member counts',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = -0':
    'refused SessionQueryValidationError: session page result.items[2].chronology contains inconsistent member counts',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = -1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = 1.5':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = NaN':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = Infinity':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = the empty string':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = "x"':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = " padded "':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = an empty array':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount = an empty object':
    'refused SessionQueryValidationError: session page result.items[2].chronology.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.sessionCount removed':
    'refused SessionQueryValidationError: session page result.items[2].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.2.chronology.startedAt = undefined':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = true':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = 0':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = -0':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = -1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = 1.5':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = NaN':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = Infinity':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = the empty string':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = "x"':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = " padded "':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = an empty array':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt = an empty object':
    'refused SessionQueryValidationError: session page result.items[2].chronology.startedAt must be a canonical timestamp or null',
  'parseSessionPageResult | page: items.2.chronology.startedAt removed':
    'refused SessionQueryValidationError: session page result.items[2].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = null':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = undefined':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = true':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = -0': 'accepted db90bc8c80b0a380d6f72beb',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = -1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = 1.5':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = NaN':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = Infinity':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = the empty string':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = "x"':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = " padded "':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = an empty array':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount = an empty object':
    'refused SessionQueryValidationError: session page result.items[2].chronology.timedSessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology.timedSessionCount removed':
    'refused SessionQueryValidationError: session page result.items[2].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.2.kind = null':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = undefined':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = true':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = 0':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = -0':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = -1':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = 1.5':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = NaN':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = Infinity':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = the empty string':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = "x"':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = " padded "':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = an empty array':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = an empty object':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind removed':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.row = null':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = undefined':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = true':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = 0':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = -0':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = -1':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = 1.5':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = NaN':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = Infinity':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = the empty string':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = "x"':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = " padded "':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = an empty array':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = an empty object':
    'refused SessionQueryValidationError: session page result.items[2].row contains an invalid serialized usage row',
  'parseSessionPageResult | page: items.2.row removed':
    'refused SessionQueryValidationError: session page result.items[2] has unknown or missing fields',
  'parseSessionPageResult | page: items.2.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[2].row contains an invalid serialized usage row',
  'parseSessionPageResult | page: items.2.row + own __proto__ key':
    'refused SessionQueryValidationError: session page result.items[2].row contains an invalid serialized usage row',
  'parseSessionPageResult | page: nextCursor = undefined':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = true':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = 0':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = -0':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = -1':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = 1.5':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = NaN':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = Infinity':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = the empty string':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = "x"':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = " padded "':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = an empty array':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor = an empty object':
    'refused SessionQueryValidationError: session page result.nextCursor must be a valid opaque cursor or null',
  'parseSessionPageResult | page: nextCursor removed':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageResult | page: requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = undefined':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = true':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = 0':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = -0':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = -1':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = NaN':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = "x"':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint removed':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageResult | page: revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = undefined':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = true':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = 0':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = -0':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = -1':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = 1.5':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = NaN':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = Infinity':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = the empty string':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = "x"':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = " padded "':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = an empty array':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = an empty object':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision removed':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageResult | page: sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = undefined':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = true':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = 0':
    'refused SessionQueryValidationError: session page result counts are smaller than the returned page',
  'parseSessionPageResult | page: sessionCount = -0':
    'refused SessionQueryValidationError: session page result counts are smaller than the returned page',
  'parseSessionPageResult | page: sessionCount = -1':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = 1.5':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = NaN':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = Infinity':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = the empty string':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = "x"':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = " padded "':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = an empty array':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount = an empty object':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: sessionCount removed':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageResult | page: itemCount = null and items = null':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: itemCount = null and items.0 = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.0 + unknown key':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.0.campaignKey = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.0.chronology = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.0.chronology + unknown key':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.0.kind = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.0.row = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.0.row + unknown key':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.2 = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.2 + unknown key':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.2.campaignKey = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.2.chronology = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.2.chronology + unknown key':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.2.kind = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.2.row = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and items.2.row + unknown key':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: itemCount = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: itemCount = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: itemCount = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.itemCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result items exceed the requested page size',
  'parseSessionPageResult | page: items.0 = null and items.2 = null':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = null and items.2 + unknown key':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = null and items.2.campaignKey = null':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = null and items.2.chronology = null':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = null and items.2.chronology + unknown key':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = null and items.2.kind = null':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = null and items.2.row = null':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = null and items.2.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result.items[0] must be an object',
  'parseSessionPageResult | page: items.0 = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.0 = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.0 = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.0.chronology = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.0.chronology + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.0.kind = null':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.0.row = null':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.0.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].row contains an invalid serialized usage row',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.2 = null':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.2 + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.2.campaignKey = null':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.2.chronology = null':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.2.chronology + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.2.kind = null':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.2.row = null':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = null and items.2.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result.items[0].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.0.campaignKey = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.0.campaignKey = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.0.campaignKey = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.chronology = null and items.0.kind = null':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.chronology = null and items.0.row = null':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.chronology = null and items.0.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].row contains an invalid serialized usage row',
  'parseSessionPageResult | page: items.0.chronology = null and items.2 = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = null and items.2 + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = null and items.2.campaignKey = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = null and items.2.chronology = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = null and items.2.chronology + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = null and items.2.kind = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = null and items.2.row = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = null and items.2.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result.items[0].chronology must be an object',
  'parseSessionPageResult | page: items.0.chronology = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.0.chronology = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.0.chronology = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.kind = null and items.0.row = null':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = null and items.0.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = null and items.2 = null':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = null and items.2 + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = null and items.2.campaignKey = null':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = null and items.2.chronology = null':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = null and items.2.chronology + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = null and items.2.kind = null':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = null and items.2.row = null':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = null and items.2.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result.items[0].kind is invalid',
  'parseSessionPageResult | page: items.0.kind = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.0.kind = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.0.kind = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.0.row = null and items.2 = null':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = null and items.2 + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = null and items.2.campaignKey = null':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = null and items.2.chronology = null':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = null and items.2.chronology + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = null and items.2.kind = null':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = null and items.2.row = null':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = null and items.2.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result.items[0].row must be an object',
  'parseSessionPageResult | page: items.0.row = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.0.row = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.0.row = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2 = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result.items[2] must be an object',
  'parseSessionPageResult | page: items.2 = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.2 = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.2 = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.campaignKey = null and items.2.chronology = null':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.campaignKey = null and items.2.chronology + unknown key':
    'refused SessionQueryValidationError: session page result.items[2].chronology has unknown or missing fields',
  'parseSessionPageResult | page: items.2.campaignKey = null and items.2.kind = null':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.campaignKey = null and items.2.row = null':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.campaignKey = null and items.2.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[2].row contains an invalid serialized usage row',
  'parseSessionPageResult | page: items.2.campaignKey = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result.items[2].campaignKey must be a non-empty trimmed string',
  'parseSessionPageResult | page: items.2.campaignKey = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.2.campaignKey = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.2.campaignKey = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.chronology = null and items.2.kind = null':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.chronology = null and items.2.row = null':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.chronology = null and items.2.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[2].row contains an invalid serialized usage row',
  'parseSessionPageResult | page: items.2.chronology = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result.items[2].chronology must be an object',
  'parseSessionPageResult | page: items.2.chronology = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.2.chronology = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.2.chronology = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.kind = null and items.2.row = null':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = null and items.2.row + unknown key':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result.items[2].kind is invalid',
  'parseSessionPageResult | page: items.2.kind = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.2.kind = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.2.kind = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: items.2.row = null and nextCursor = null':
    'refused SessionQueryValidationError: session page result.items[2].row must be an object',
  'parseSessionPageResult | page: items.2.row = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.2.row = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: items.2.row = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: nextCursor = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: nextCursor = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: nextCursor = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result.sessionCount must be a non-negative safe integer',
  'parseSessionPageResult | page: requestFingerprint = null and revision = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: requestFingerprint = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionPageResult | page: revision = null and sessionCount = null':
    'refused SessionQueryValidationError: session page result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | the children': 'accepted 2b517b5c2949cdd723fbd879',
  'parseSessionCampaignChildrenResult | a mismatched campaign key':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | a root of another campaign':
    'refused SessionQueryValidationError: campaign children result root has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | a null root': 'accepted f43a5e021abaf285293cced4',
  'parseSessionCampaignChildrenResult | too many items':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: (root) = null':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = undefined':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = true':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = 0':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = -0':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = -1':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = 1.5':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = NaN':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = Infinity':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = the empty string':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = "x"':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = " padded "':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = an empty array':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenResult | children: (root) = an empty object':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenResult | children: (root) + unknown key':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenResult | children: (root) + own __proto__ key':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenResult | children: campaignKey = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = undefined':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = true':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = 0':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = -0':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = -1':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = 1.5':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = NaN':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = Infinity':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = the empty string':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = "x"':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = " padded "':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = an empty array':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = an empty object':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey removed':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenResult | children: itemCount = null':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = undefined':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = true':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = 0':
    'refused SessionQueryValidationError: campaign children result counts are smaller than the returned page',
  'parseSessionCampaignChildrenResult | children: itemCount = -0':
    'refused SessionQueryValidationError: campaign children result counts are smaller than the returned page',
  'parseSessionCampaignChildrenResult | children: itemCount = -1':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = 1.5':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = NaN':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = Infinity':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = the empty string':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = "x"':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = " padded "':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = an empty array':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = an empty object':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount removed':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenResult | children: items = null':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = undefined':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = true':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = 0':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = -0':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = -1':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = 1.5':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = NaN':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = Infinity':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = the empty string':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = "x"':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = " padded "':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = an empty array': 'accepted 13ddd25baa95e3929a294ce4',
  'parseSessionCampaignChildrenResult | children: items = an empty object':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items removed':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenResult | children: items with a leading hole':
    'refused SessionQueryValidationError: campaign children result counts are smaller than the returned page',
  'parseSessionCampaignChildrenResult | children: items with its first element repeated':
    'refused SessionQueryValidationError: campaign children result counts are smaller than the returned page',
  'parseSessionCampaignChildrenResult | children: items.0 = null':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = undefined':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = true':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = 0':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = -0':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = -1':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = 1.5':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = NaN':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = Infinity':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = the empty string':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = "x"':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = " padded "':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = an empty array':
    'refused SessionQueryValidationError: campaign children result.items[0] must be an object',
  'parseSessionCampaignChildrenResult | children: items.0 = an empty object':
    'refused SessionQueryValidationError: campaign children result.items[0] contains an invalid serialized usage row',
  'parseSessionCampaignChildrenResult | children: items.0 + unknown key':
    'refused SessionQueryValidationError: campaign children result.items[0] contains an invalid serialized usage row',
  'parseSessionCampaignChildrenResult | children: items.0 + own __proto__ key':
    'refused SessionQueryValidationError: campaign children result.items[0] contains an invalid serialized usage row',
  'parseSessionCampaignChildrenResult | children: nextCursor = undefined':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = true':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = 0':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = -0':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = -1':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = 1.5':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = NaN':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = Infinity':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = the empty string':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = "x"':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = " padded "':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = an empty array':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor = an empty object':
    'refused SessionQueryValidationError: campaign children result.nextCursor must be a valid opaque cursor or null',
  'parseSessionCampaignChildrenResult | children: nextCursor removed':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = undefined':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = true':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = 0':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = -0':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = -1':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = NaN':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = "x"':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint removed':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenResult | children: revision = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = undefined':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = true':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = 0':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = -0':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = -1':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = 1.5':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = NaN':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = Infinity':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = the empty string':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = "x"':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = " padded "':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = an empty array':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = an empty object':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision removed':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenResult | children: root = null': 'accepted f43a5e021abaf285293cced4',
  'parseSessionCampaignChildrenResult | children: root = undefined':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = true':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = 0':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = -0':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = -1':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = 1.5':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = NaN':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = Infinity':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = the empty string':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = "x"':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = " padded "':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = an empty array':
    'refused SessionQueryValidationError: campaign children result.root must be an object',
  'parseSessionCampaignChildrenResult | children: root = an empty object':
    'refused SessionQueryValidationError: campaign children result.root contains an invalid serialized usage row',
  'parseSessionCampaignChildrenResult | children: root removed':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenResult | children: root + unknown key':
    'refused SessionQueryValidationError: campaign children result.root contains an invalid serialized usage row',
  'parseSessionCampaignChildrenResult | children: root + own __proto__ key':
    'refused SessionQueryValidationError: campaign children result.root contains an invalid serialized usage row',
  'parseSessionCampaignChildrenResult | children: sessionCount = null':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = undefined':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = true':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = 0':
    'refused SessionQueryValidationError: campaign children result counts are smaller than the returned page',
  'parseSessionCampaignChildrenResult | children: sessionCount = -0':
    'refused SessionQueryValidationError: campaign children result counts are smaller than the returned page',
  'parseSessionCampaignChildrenResult | children: sessionCount = -1':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = 1.5':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = NaN':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = Infinity':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = the empty string':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = "x"':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = " padded "':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = an empty array':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount = an empty object':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: sessionCount removed':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenResult | children: campaignKey = null and itemCount = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = null and items = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = null and nextCursor = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = null and requestFingerprint = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: campaignKey = null and revision = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: campaignKey = null and root = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = null and root + unknown key':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: campaignKey = null and sessionCount = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched campaign key',
  'parseSessionCampaignChildrenResult | children: itemCount = null and items = null':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: itemCount = null and nextCursor = null':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = null and requestFingerprint = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: itemCount = null and revision = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: itemCount = null and root = null':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = null and root + unknown key':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: itemCount = null and sessionCount = null':
    'refused SessionQueryValidationError: campaign children result.itemCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: items = null and nextCursor = null':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = null and requestFingerprint = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: items = null and revision = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: items = null and root = null':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = null and root + unknown key':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: items = null and sessionCount = null':
    'refused SessionQueryValidationError: campaign children result items exceed the requested page size',
  'parseSessionCampaignChildrenResult | children: nextCursor = null and requestFingerprint = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: nextCursor = null and revision = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: nextCursor = null and root = null':
    'accepted f43a5e021abaf285293cced4',
  'parseSessionCampaignChildrenResult | children: nextCursor = null and root + unknown key':
    'refused SessionQueryValidationError: campaign children result.root contains an invalid serialized usage row',
  'parseSessionCampaignChildrenResult | children: nextCursor = null and sessionCount = null':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = null and revision = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = null and root = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = null and root + unknown key':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: requestFingerprint = null and sessionCount = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = null and root = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = null and root + unknown key':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: revision = null and sessionCount = null':
    'refused SessionQueryValidationError: campaign children result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenResult | children: root = null and sessionCount = null':
    'refused SessionQueryValidationError: campaign children result.sessionCount must be a non-negative safe integer',
  'parseSessionNeighborResult | the neighbors': 'accepted 12d809b9c8634954cd6ca342',
  'parseSessionNeighborResult | missing with neighbors':
    'refused SessionQueryValidationError: a missing session neighbor result cannot contain neighbors',
  'parseSessionNeighborResult | missing without neighbors': 'accepted 1f250efe984a8ad1f7362f80',
  'parseSessionNeighborResult | neighbors: (root) = null':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = undefined':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = true':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = 0':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = -0':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = -1':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = 1.5':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = NaN':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = Infinity':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = the empty string':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = "x"':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = " padded "':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = an empty array':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborResult | neighbors: (root) = an empty object':
    'refused SessionQueryValidationError: session neighbor result has unknown or missing fields',
  'parseSessionNeighborResult | neighbors: (root) + unknown key':
    'refused SessionQueryValidationError: session neighbor result has unknown or missing fields',
  'parseSessionNeighborResult | neighbors: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session neighbor result has unknown or missing fields',
  'parseSessionNeighborResult | neighbors: found = null':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = undefined':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = 0':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = -0':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = -1':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = 1.5':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = NaN':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = Infinity':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = the empty string':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = "x"':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = " padded "':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = an empty array':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = an empty object':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found removed':
    'refused SessionQueryValidationError: session neighbor result has unknown or missing fields',
  'parseSessionNeighborResult | neighbors: next = null': 'accepted 989f96d4b30648853e599c02',
  'parseSessionNeighborResult | neighbors: next = undefined':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = true':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = 0':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = -0':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = -1':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = 1.5':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = NaN':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = Infinity':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = the empty string':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = "x"':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = " padded "':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = an empty array':
    'refused SessionQueryValidationError: session neighbor result.next must be an object',
  'parseSessionNeighborResult | neighbors: next = an empty object':
    'refused SessionQueryValidationError: session neighbor result.next contains an invalid serialized usage row',
  'parseSessionNeighborResult | neighbors: next removed':
    'refused SessionQueryValidationError: session neighbor result has unknown or missing fields',
  'parseSessionNeighborResult | neighbors: next + unknown key':
    'refused SessionQueryValidationError: session neighbor result.next contains an invalid serialized usage row',
  'parseSessionNeighborResult | neighbors: next + own __proto__ key':
    'refused SessionQueryValidationError: session neighbor result.next contains an invalid serialized usage row',
  'parseSessionNeighborResult | neighbors: previous = null': 'accepted 93c980bd3fb18850cb7177bd',
  'parseSessionNeighborResult | neighbors: previous = undefined':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = true':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = 0':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = -0':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = -1':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = 1.5':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = NaN':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = Infinity':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = the empty string':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = "x"':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = " padded "':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = an empty array':
    'refused SessionQueryValidationError: session neighbor result.previous must be an object',
  'parseSessionNeighborResult | neighbors: previous = an empty object':
    'refused SessionQueryValidationError: session neighbor result.previous contains an invalid serialized usage row',
  'parseSessionNeighborResult | neighbors: previous removed':
    'refused SessionQueryValidationError: session neighbor result has unknown or missing fields',
  'parseSessionNeighborResult | neighbors: previous + unknown key':
    'refused SessionQueryValidationError: session neighbor result.previous contains an invalid serialized usage row',
  'parseSessionNeighborResult | neighbors: previous + own __proto__ key':
    'refused SessionQueryValidationError: session neighbor result.previous contains an invalid serialized usage row',
  'parseSessionNeighborResult | neighbors: requestFingerprint = null':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = undefined':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = true':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = 0':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = -0':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = -1':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = NaN':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = "x"':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint removed':
    'refused SessionQueryValidationError: session neighbor result has unknown or missing fields',
  'parseSessionNeighborResult | neighbors: revision = null':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = undefined':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = true':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = 0':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = -0':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = -1':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = 1.5':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = NaN':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = Infinity':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = the empty string':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = "x"':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = " padded "':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = an empty array':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision = an empty object':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: revision removed':
    'refused SessionQueryValidationError: session neighbor result has unknown or missing fields',
  'parseSessionNeighborResult | neighbors: found = null and next = null':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = null and next + unknown key':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = null and previous = null':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = null and previous + unknown key':
    'refused SessionQueryValidationError: session neighbor result.found must be a boolean',
  'parseSessionNeighborResult | neighbors: found = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: found = null and revision = null':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: next = null and previous = null': 'accepted a90060a698069a24074366e4',
  'parseSessionNeighborResult | neighbors: next = null and previous + unknown key':
    'refused SessionQueryValidationError: session neighbor result.previous contains an invalid serialized usage row',
  'parseSessionNeighborResult | neighbors: next = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: next = null and revision = null':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: previous = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: previous = null and revision = null':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionNeighborResult | neighbors: requestFingerprint = null and revision = null':
    'refused SessionQueryValidationError: session neighbor result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | the lookup': 'accepted 8a174acee6a8685602156e0b',
  'parseSessionLookupResult | found without a row':
    'refused SessionQueryValidationError: session lookup result.found must match the presence of its row',
  'parseSessionLookupResult | missing with a row':
    'refused SessionQueryValidationError: session lookup result.found must match the presence of its row',
  'parseSessionLookupResult | a row of another identity':
    'refused SessionQueryValidationError: session lookup result.row does not match the requested identity',
  'parseSessionLookupResult | lookup: (root) = null':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = undefined':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = true':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = 0':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = -0':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = -1':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = 1.5':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = NaN':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = Infinity':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = the empty string':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = "x"':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = " padded "':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = an empty array':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupResult | lookup: (root) = an empty object':
    'refused SessionQueryValidationError: session lookup result has unknown or missing fields',
  'parseSessionLookupResult | lookup: (root) + unknown key':
    'refused SessionQueryValidationError: session lookup result has unknown or missing fields',
  'parseSessionLookupResult | lookup: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session lookup result has unknown or missing fields',
  'parseSessionLookupResult | lookup: found = null':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = undefined':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = 0':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = -0':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = -1':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = 1.5':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = NaN':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = Infinity':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = the empty string':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = "x"':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = " padded "':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = an empty array':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = an empty object':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found removed':
    'refused SessionQueryValidationError: session lookup result has unknown or missing fields',
  'parseSessionLookupResult | lookup: requestFingerprint = null':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = undefined':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = true':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = 0':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = -0':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = -1':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = NaN':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = "x"':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint removed':
    'refused SessionQueryValidationError: session lookup result has unknown or missing fields',
  'parseSessionLookupResult | lookup: revision = null':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = undefined':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = true':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = 0':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = -0':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = -1':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = 1.5':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = NaN':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = Infinity':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = the empty string':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = "x"':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = " padded "':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = an empty array':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = an empty object':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision removed':
    'refused SessionQueryValidationError: session lookup result has unknown or missing fields',
  'parseSessionLookupResult | lookup: row = null':
    'refused SessionQueryValidationError: session lookup result.found must match the presence of its row',
  'parseSessionLookupResult | lookup: row = undefined':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = true':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = 0':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = -0':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = -1':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = 1.5':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = NaN':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = Infinity':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = the empty string':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = "x"':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = " padded "':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = an empty array':
    'refused SessionQueryValidationError: session lookup result.row must be an object',
  'parseSessionLookupResult | lookup: row = an empty object':
    'refused SessionQueryValidationError: session lookup result.row contains an invalid serialized usage row',
  'parseSessionLookupResult | lookup: row removed':
    'refused SessionQueryValidationError: session lookup result has unknown or missing fields',
  'parseSessionLookupResult | lookup: row + unknown key':
    'refused SessionQueryValidationError: session lookup result.row contains an invalid serialized usage row',
  'parseSessionLookupResult | lookup: row + own __proto__ key':
    'refused SessionQueryValidationError: session lookup result.row contains an invalid serialized usage row',
  'parseSessionLookupResult | lookup: found = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: found = null and revision = null':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: found = null and row = null':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: found = null and row + unknown key':
    'refused SessionQueryValidationError: session lookup result.found must be a boolean',
  'parseSessionLookupResult | lookup: requestFingerprint = null and revision = null':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = null and row = null':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: requestFingerprint = null and row + unknown key':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = null and row = null':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult | lookup: revision = null and row + unknown key':
    'refused SessionQueryValidationError: session lookup result has a mismatched revision or request fingerprint',
  'parseSessionLookupResult (sourced) | the sourced lookup': 'accepted 52ade4b1789660030d4d2521',
  'parseSessionLookupResult (sourced) | the exact lookup': 'accepted 52ade4b1789660030d4d2521',
  'parseSessionPageServerResult | ok': 'accepted 76cc4940dea83d2fa80a515e',
  'parseSessionPageServerResult | failed': 'accepted 048e88e4364a81dea41c05d6',
  'parseSessionPageServerResult | failed with RevisionExpired': 'accepted 73a1de16e7b31688dd37e65b',
  'parseSessionPageServerResult | ok as a string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: (root) = null':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = undefined':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = true':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = 0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = -0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = -1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = 1.5':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = NaN':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = Infinity':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = the empty string':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = "x"':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = " padded "':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = an empty array':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | ok: (root) = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: (root) + unknown key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionPageServerResult | ok: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionPageServerResult | ok: data = null':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = undefined':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = true':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = 0':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = -0':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = -1':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = 1.5':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = NaN':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = Infinity':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = the empty string':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = "x"':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = " padded "':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = an empty array':
    'refused SessionQueryValidationError: session page result must be an object',
  'parseSessionPageServerResult | ok: data = an empty object':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageServerResult | ok: data removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionPageServerResult | ok: data + unknown key':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageServerResult | ok: data + own __proto__ key':
    'refused SessionQueryValidationError: session page result has unknown or missing fields',
  'parseSessionPageServerResult | ok: ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = undefined':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = 0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = -0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = -1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = 1.5':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = NaN':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = Infinity':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = the empty string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = "x"':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = " padded "':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = an empty array':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: ok removed':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | ok: requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: requestFingerprint removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionPageServerResult | ok: revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | ok: revision removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionPageServerResult | failed: (root) = null':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = undefined':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = true':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = 0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = -0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = -1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = 1.5':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = NaN':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = Infinity':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = the empty string':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = "x"':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = " padded "':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = an empty array':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionPageServerResult | failed: (root) = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: (root) + unknown key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionPageServerResult | failed: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionPageServerResult | failed: error = null':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = undefined':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = true':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = 0':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = -0':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = -1':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = 1.5':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = NaN':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = Infinity':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = the empty string':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = "x"':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = " padded "':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = an empty array':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionPageServerResult | failed: error = an empty object':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionPageServerResult | failed: error removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionPageServerResult | failed: error + unknown key':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionPageServerResult | failed: error + own __proto__ key':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionPageServerResult | failed: error.message = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = "x"': 'accepted 54caf2faf971f0d918efd444',
  'parseSessionPageServerResult | failed: error.message = " padded "': 'accepted 03c3e50d3ccf20a0e9954f32',
  'parseSessionPageServerResult | failed: error.message = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionPageServerResult | failed: error.revision = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = "x"':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = " padded "':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionPageServerResult | failed: error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = "x"':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = " padded "':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.tag removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionPageServerResult | failed: ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = undefined':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = true':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionPageServerResult | failed: ok = 0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = -0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = -1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = 1.5':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = NaN':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = Infinity':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = the empty string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = "x"':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = " padded "':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = an empty array':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok removed':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: requestFingerprint removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionPageServerResult | failed: revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: revision removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionPageServerResult | failed: error = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: error = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: error = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: error.message = null and error.revision = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = null and error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.message = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: error.message = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: error.message = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: error.revision = null and error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionPageServerResult | failed: error.revision = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: error.revision = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: error.revision = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: error.tag = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: error.tag = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: error.tag = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionPageServerResult | failed: ok = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: ok = null and revision = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionPageServerResult | failed: requestFingerprint = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok': 'accepted ab4818bfab9f9e646da0dd60',
  'parseSessionCampaignChildrenServerResult | failed': 'accepted 60dd1f2206ce0560b0f7911c',
  'parseSessionCampaignChildrenServerResult | failed with RevisionExpired': 'accepted 8dea6407b4b6930d9cc5a79c',
  'parseSessionCampaignChildrenServerResult | ok as a string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: (root) = null':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = undefined':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = true':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = 0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = -0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = -1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = 1.5':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = NaN':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = Infinity':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = the empty string':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = "x"':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = " padded "':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = an empty array':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: (root) = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: (root) + unknown key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | ok: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | ok: data = null':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = undefined':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = true':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = 0':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = -0':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = -1':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = 1.5':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = NaN':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = Infinity':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = the empty string':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = "x"':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = " padded "':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = an empty array':
    'refused SessionQueryValidationError: campaign children result must be an object',
  'parseSessionCampaignChildrenServerResult | ok: data = an empty object':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | ok: data removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | ok: data + unknown key':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | ok: data + own __proto__ key':
    'refused SessionQueryValidationError: campaign children result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | ok: ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = undefined':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = 0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = -0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = -1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = 1.5':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = NaN':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = Infinity':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = the empty string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = "x"':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = " padded "':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = an empty array':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: ok removed':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: requestFingerprint removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | ok: revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | ok: revision removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: (root) = null':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = undefined':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = true':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = 0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = -0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = -1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = 1.5':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = NaN':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = Infinity':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = the empty string':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = "x"':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = " padded "':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = an empty array':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionCampaignChildrenServerResult | failed: (root) = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: (root) + unknown key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: error = null':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = undefined':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = true':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = 0':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = -0':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = -1':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = 1.5':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = NaN':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = Infinity':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = the empty string':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = "x"':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = " padded "':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = an empty array':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionCampaignChildrenServerResult | failed: error = an empty object':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: error removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: error + unknown key':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: error + own __proto__ key':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: error.message = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = "x"': 'accepted 97ef2ddc0ac3ed356cc1cfd6',
  'parseSessionCampaignChildrenServerResult | failed: error.message = " padded "': 'accepted 4c760371f0f9d29c0308459f',
  'parseSessionCampaignChildrenServerResult | failed: error.message = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = "x"':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = " padded "':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = "x"':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = " padded "':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.tag removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = undefined':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = true':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: ok = 0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = -0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = -1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = 1.5':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = NaN':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = Infinity':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = the empty string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = "x"':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = " padded "':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = an empty array':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok removed':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: revision removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionCampaignChildrenServerResult | failed: error = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: error = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: error = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: error.message = null and error.revision = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = null and error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.message = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: error.message = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: error.message = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = null and error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: error.revision = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: error.tag = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionCampaignChildrenServerResult | failed: ok = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: ok = null and revision = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionCampaignChildrenServerResult | failed: requestFingerprint = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok': 'accepted 1b75758f00ee9b2ab4339f44',
  'parseSessionNeighborServerResult | failed': 'accepted 708d69954225f9f52cbdfcc3',
  'parseSessionNeighborServerResult | failed with RevisionExpired': 'accepted eb23787dcdf7476401ccee64',
  'parseSessionNeighborServerResult | ok as a string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: (root) = null':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = undefined':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = true':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = 0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = -0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = -1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = 1.5':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = NaN':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = Infinity':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = the empty string':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = "x"':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = " padded "':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = an empty array':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | ok: (root) = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: (root) + unknown key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionNeighborServerResult | ok: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionNeighborServerResult | ok: data = null':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = undefined':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = true':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = 0':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = -0':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = -1':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = 1.5':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = NaN':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = Infinity':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = the empty string':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = "x"':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = " padded "':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = an empty array':
    'refused SessionQueryValidationError: session neighbor result must be an object',
  'parseSessionNeighborServerResult | ok: data = an empty object':
    'refused SessionQueryValidationError: session neighbor result has unknown or missing fields',
  'parseSessionNeighborServerResult | ok: data removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionNeighborServerResult | ok: data + unknown key':
    'refused SessionQueryValidationError: session neighbor result has unknown or missing fields',
  'parseSessionNeighborServerResult | ok: data + own __proto__ key':
    'refused SessionQueryValidationError: session neighbor result has unknown or missing fields',
  'parseSessionNeighborServerResult | ok: ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = undefined':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = 0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = -0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = -1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = 1.5':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = NaN':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = Infinity':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = the empty string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = "x"':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = " padded "':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = an empty array':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: ok removed':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | ok: requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: requestFingerprint removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionNeighborServerResult | ok: revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | ok: revision removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: (root) = null':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = undefined':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = true':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = 0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = -0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = -1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = 1.5':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = NaN':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = Infinity':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = the empty string':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = "x"':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = " padded "':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = an empty array':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionNeighborServerResult | failed: (root) = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: (root) + unknown key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: error = null':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = undefined':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = true':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = 0':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = -0':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = -1':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = 1.5':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = NaN':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = Infinity':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = the empty string':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = "x"':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = " padded "':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = an empty array':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionNeighborServerResult | failed: error = an empty object':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: error removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: error + unknown key':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: error + own __proto__ key':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: error.message = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = "x"': 'accepted c364f839408c10b9e35fc94f',
  'parseSessionNeighborServerResult | failed: error.message = " padded "': 'accepted e68c61e48aff6edf854ced4a',
  'parseSessionNeighborServerResult | failed: error.message = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: error.revision = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = "x"':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = " padded "':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = "x"':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = " padded "':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.tag removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = undefined':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = true':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: ok = 0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = -0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = -1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = 1.5':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = NaN':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = Infinity':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = the empty string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = "x"':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = " padded "':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = an empty array':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok removed':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: requestFingerprint removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: revision removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionNeighborServerResult | failed: error = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: error = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: error = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: error.message = null and error.revision = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = null and error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.message = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: error.message = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: error.message = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: error.revision = null and error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionNeighborServerResult | failed: error.revision = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: error.revision = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: error.revision = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: error.tag = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: error.tag = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: error.tag = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionNeighborServerResult | failed: ok = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: ok = null and revision = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionNeighborServerResult | failed: requestFingerprint = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok': 'accepted 66e1805f41e7661b73da9700',
  'parseSessionLookupServerResult | failed': 'accepted d61a00c4ee67410250195a5f',
  'parseSessionLookupServerResult | failed with RevisionExpired': 'accepted 3beb45c6602ffae469d9e0f1',
  'parseSessionLookupServerResult | ok as a string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: (root) = null':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = undefined':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = true':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = 0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = -0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = -1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = 1.5':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = NaN':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = Infinity':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = the empty string':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = "x"':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = " padded "':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = an empty array':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | ok: (root) = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: (root) + unknown key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionLookupServerResult | ok: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionLookupServerResult | ok: data = null':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = undefined':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = true':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = 0':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = -0':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = -1':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = 1.5':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = NaN':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = Infinity':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = the empty string':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = "x"':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = " padded "':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = an empty array':
    'refused SessionQueryValidationError: session lookup result must be an object',
  'parseSessionLookupServerResult | ok: data = an empty object':
    'refused SessionQueryValidationError: session lookup result has unknown or missing fields',
  'parseSessionLookupServerResult | ok: data removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionLookupServerResult | ok: data + unknown key':
    'refused SessionQueryValidationError: session lookup result has unknown or missing fields',
  'parseSessionLookupServerResult | ok: data + own __proto__ key':
    'refused SessionQueryValidationError: session lookup result has unknown or missing fields',
  'parseSessionLookupServerResult | ok: ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = undefined':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = 0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = -0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = -1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = 1.5':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = NaN':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = Infinity':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = the empty string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = "x"':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = " padded "':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = an empty array':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: ok removed':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | ok: requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: requestFingerprint removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionLookupServerResult | ok: revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | ok: revision removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionLookupServerResult | failed: (root) = null':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = undefined':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = true':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = 0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = -0':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = -1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = 1.5':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = NaN':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = Infinity':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = the empty string':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = "x"':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = " padded "':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = an empty array':
    'refused SessionQueryValidationError: session query server result must be an object',
  'parseSessionLookupServerResult | failed: (root) = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: (root) + unknown key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionLookupServerResult | failed: (root) + own __proto__ key':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionLookupServerResult | failed: error = null':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = undefined':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = true':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = 0':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = -0':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = -1':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = 1.5':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = NaN':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = Infinity':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = the empty string':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = "x"':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = " padded "':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = an empty array':
    'refused SessionQueryValidationError: session query server result.error must be an object',
  'parseSessionLookupServerResult | failed: error = an empty object':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionLookupServerResult | failed: error removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionLookupServerResult | failed: error + unknown key':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionLookupServerResult | failed: error + own __proto__ key':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionLookupServerResult | failed: error.message = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = "x"': 'accepted 54f9639d2b6709348596c9eb',
  'parseSessionLookupServerResult | failed: error.message = " padded "': 'accepted ea86b175a1ce7a824a2d9453',
  'parseSessionLookupServerResult | failed: error.message = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionLookupServerResult | failed: error.revision = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = "x"':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = " padded "':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionLookupServerResult | failed: error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = undefined':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = true':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = 0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = -0':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = -1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = 1.5':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = NaN':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = Infinity':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = the empty string':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = "x"':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = " padded "':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = an empty array':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag = an empty object':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.tag removed':
    'refused SessionQueryValidationError: session query server result.error has unknown or missing fields',
  'parseSessionLookupServerResult | failed: ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = undefined':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = true':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionLookupServerResult | failed: ok = 0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = -0':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = -1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = 1.5':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = NaN':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = Infinity':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = the empty string':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = "x"':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = " padded "':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = an empty array':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = an empty object':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok removed':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: requestFingerprint removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionLookupServerResult | failed: revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = undefined':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = true':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = 0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = -0':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = -1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = 1.5':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = NaN':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = Infinity':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = the empty string':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = "x"':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = " padded "':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = an empty array':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision = an empty object':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: revision removed':
    'refused SessionQueryValidationError: session query server result has unknown or missing fields',
  'parseSessionLookupServerResult | failed: error = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: error = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: error = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: error.message = null and error.revision = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = null and error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.message = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: error.message = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: error.message = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: error.revision = null and error.tag = null':
    'refused SessionQueryValidationError: session query server result.error is invalid',
  'parseSessionLookupServerResult | failed: error.revision = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: error.revision = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: error.revision = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: error.tag = null and ok = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: error.tag = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: error.tag = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'parseSessionLookupServerResult | failed: ok = null and requestFingerprint = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: ok = null and revision = null':
    'refused SessionQueryValidationError: session query server result.ok must be a boolean',
  'parseSessionLookupServerResult | failed: requestFingerprint = null and revision = null':
    'refused SessionQueryValidationError: session query server result has a mismatched revision or request fingerprint',
  'sessionQueryFingerprint | the full request': 'accepted 4b06d52106532c11ea87a08f',
  'sessionQueryFingerprint | the plain request': 'accepted 612a12d34d1767d909e8eefa',
  'sessionQueryFingerprint | keys in another order': 'accepted 612a12d34d1767d909e8eefa',
  'sessionCampaignChildrenFingerprint | the full request': 'accepted 40b9c7c124b21a39452a9aab',
  'sessionCampaignChildrenFingerprint | the plain request': 'accepted 7dc58751e160e83d10a3ec4a',
  'sessionCampaignChildrenFingerprint | keys in another order': 'accepted 7dc58751e160e83d10a3ec4a',
  'sessionNeighborFingerprint | the full request': 'accepted 02f29279e406cb0c92890bfe',
  'sessionNeighborFingerprint | the plain request': 'accepted 045b4bb4a0c741c85416412e',
  'sessionNeighborFingerprint | keys in another order': 'accepted 045b4bb4a0c741c85416412e',
  'sessionLookupFingerprint | valid': 'accepted ba15d58577682070a3c08630',
  'sessionLookupFingerprint | with a source': 'accepted 81e5e724e4aa96c569497e3c',
  'sessionLookupFingerprint | source undefined':
    'refused SessionQueryValidationError: session lookup request has unknown or missing fields',
};

describe('session query parsers (characterization recorded on 0833f005)', () => {
  test('every case keeps its recorded outcome, class and message', () => {
    expect(outcomesOf(sessionQueryCharacterizationCases())).toStrictEqual(SESSION_QUERY_OUTCOMES);
  });
});
