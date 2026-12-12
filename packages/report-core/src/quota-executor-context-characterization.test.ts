/**
 * Characterization of the stored provider quota, executor observation and project group parsers, and of the
 * provider quota history wire parsers (plan 148, packet E2), recorded on 1ebce183 before their conversion to
 * Effect Schema. Each case (inputs in `quota-executor-context-characterization.test-fixture.ts`) is accepted
 * with a digest of its exact output (key order, `undefined` keys, holes and `-0` included; `null` and
 * `false` are outputs too) or refused with its thrown class and exact message. A stored-fact schema accepts
 * exactly what the hand guard accepted (decision 6) and the wire parsers keep their answers: the tables must
 * pass unchanged after the conversion.
 *
 * One class of case answers differently, by decision: a vocabulary field whose text cannot be read (an object
 * whose `toString` is not callable, which JSON can write) made the hand guard throw a `TypeError` out of
 * `String()`. It is now refused like any other malformed value: the stored observation reads `null` and the
 * history result throws `ProviderQuotaValidationError`. Each such entry carries the base answer in a comment.
 * The cases added after the conversion were recorded on 1ebce183 too; only those differ.
 */
import { describe, expect, test } from 'bun:test';
import { outcomesOf } from './parser-characterization.test-fixture';
import {
  executorObservationCharacterizationCases,
  projectGroupCharacterizationCases,
  quotaHistoryCharacterizationCases,
  quotaObservationCharacterizationCases,
} from './quota-executor-context-characterization.test-fixture';

// recorded on 1ebce183, 2026-12-11
const QUOTA_OBSERVATION_OUTCOMES: Readonly<Record<string, string>> = {
  // Differs from the hand guard, which threw: base answer 'refused TypeError: No default value'.
  'parseProviderQuotaObservation | observation: state as an object whose toString is null':
    'accepted 74234e98afe7498fb5daf1f3',
  // Differs from the hand guard, which threw: base answer 'refused TypeError: No default value'.
  'parseProviderQuotaObservation | observation: source confidence as an object whose toString is a string':
    'accepted 74234e98afe7498fb5daf1f3',
  // Differs from the hand guard, which threw: base answer 'refused TypeError: No default value'.
  'parseProviderQuotaObservation | observation: source mode as an object whose toString is null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex fingerprint-scoped': 'accepted 2ce37fdbf6c7cc4d2d2b7d98',
  'parseProviderQuotaObservation | observation: claude unscoped': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: opencode empty scope': 'accepted ca1a7f1a898aa09a7312efd1',
  'parseProviderQuotaObservation | observation: state ok': 'accepted 2ce37fdbf6c7cc4d2d2b7d98',
  'parseProviderQuotaObservation | observation: state partial': 'accepted 09de0e14dc6aed6f27aa9dcf',
  'parseProviderQuotaObservation | observation: state auth-required': 'accepted 24f0c9443703802d120de7af',
  'parseProviderQuotaObservation | observation: state unsupported': 'accepted 1a64a44bd7fbd34d4e668125',
  'parseProviderQuotaObservation | observation: state stale': 'accepted 2fe56e08278b8c032093f237',
  'parseProviderQuotaObservation | observation: state error': 'accepted 4c957a6733effec1525a90c1',
  'parseProviderQuotaObservation | observation: source authoritative poll': 'accepted c87edf5ea82f54998a4db832',
  'parseProviderQuotaObservation | observation: source authoritative push': 'accepted b372022988ad101e62d27c6e',
  'parseProviderQuotaObservation | observation: source authoritative backfill': 'accepted ff40e5f2f6820bb41128dcc2',
  'parseProviderQuotaObservation | observation: source historical poll': 'accepted 643d8fa1571d83d6c009aef1',
  'parseProviderQuotaObservation | observation: source historical push': 'accepted fc738f193f0e0cffb4e0ca0e',
  'parseProviderQuotaObservation | observation: source historical backfill': 'accepted c934c944984157ca2030e6df',
  'parseProviderQuotaObservation | observation: source derived poll': 'accepted becefd52d868b4708b3358de',
  'parseProviderQuotaObservation | observation: source derived push': 'accepted e9e1270e64f4959605c2af64',
  'parseProviderQuotaObservation | observation: source derived backfill': 'accepted ed293d8c3725992f0a0bb009',
  'parseProviderQuotaObservation | observation: source confidence as a one-element list':
    'accepted 9ef359c6b0e613019e10a256',
  'parseProviderQuotaObservation | observation: source mode as a one-element list': 'accepted 3f21b174305288fc68be9ea9',
  'parseProviderQuotaObservation | observation: state as a one-element list': 'accepted 0d74d987af4754dff6312394',
  'parseProviderQuotaObservation | observation: source key padded': 'accepted e68595fc2748bb01875ff61a',
  'parseProviderQuotaObservation | observation: source key blank': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: source with no key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: source as a list': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: machineId padded': 'accepted 9c7ee4e6c6e83f8bf591f501',
  'parseProviderQuotaObservation | observation: machineId blank': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: providerKey blank': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: providerLabel padded': 'accepted 003c21b08dfe1ac92adcde8d',
  'parseProviderQuotaObservation | observation: accountScope blank': 'accepted a678524d4e4993aa0fbf2391',
  'parseProviderQuotaObservation | observation: machineLabel empty': 'accepted 818f2109da7664c3e1ed1722',
  'parseProviderQuotaObservation | observation: plan empty': 'accepted 54064fd78a9562efa2961d3c',
  'parseProviderQuotaObservation | observation: observedAt without milliseconds': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: observedAt with an offset': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: observedAt as a Date': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: observedAt as epoch milliseconds': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: observedAt in another year format': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: providerGeneratedAt without milliseconds':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: providerGeneratedAt canonical': 'accepted f6261227f9ea7fd2f8a7263f',
  'parseProviderQuotaObservation | observation: windows absent': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: windows undefined': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: windows null': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: windows a string': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: windows an object': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: windows empty': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: windows with one hole after them': 'accepted 93e86e1cc41d19de38aadbff',
  'parseProviderQuotaObservation | observation: windows with one hole between them':
    'accepted b95bddead3550ce4f0abc4fc',
  'parseProviderQuotaObservation | observation: windows of one hole': 'accepted 4cf8048a8ac3a01cf8febe18',
  'parseProviderQuotaObservation | observation: windows of two holes': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: windows with two holes': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: windows with an undefined entry': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: windows with a null entry': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: windows with a repeated id': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: windows whose ids differ only by case':
    'accepted 7035c7921d6b90baeca7dd6a',
  'parseProviderQuotaObservation | observation: windows whose ids are one key once well formed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a window id with a lone surrogate': 'accepted 4a937fb4fbaf786957019b0b',
  'parseProviderQuotaObservation | observation: a window id padded': 'accepted 2de8b024b27ac9029277ccde',
  'parseProviderQuotaObservation | observation: a window id blank': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a window usedPercent at 0': 'accepted 6fd5f110b482524bf2ab3a1a',
  'parseProviderQuotaObservation | observation: a window usedPercent at 100': 'accepted 824c1c2dba17f179c8f3eecd',
  'parseProviderQuotaObservation | observation: a window usedPercent over 100': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a window usedPercent below 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a window remainingPercent -0': 'accepted c095e66f6449221c13ddca1d',
  'parseProviderQuotaObservation | observation: a window limitSeconds at the smallest positive number':
    'accepted 5d74ffa2af4dd4c8562dd859',
  'parseProviderQuotaObservation | observation: a window limitSeconds unsafe': 'accepted a950d0ac43a406cc7fcb1f04',
  'parseProviderQuotaObservation | observation: a window limitSeconds 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a window resetsAt with an offset': 'accepted cec10db8824531522ed07293',
  'parseProviderQuotaObservation | observation: a window resetsAt on 30 February': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a window group blank': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a window scope unknown': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a window scope inherited name': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a window blocked as 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a window with every optional key removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a window as a class instance': 'accepted 1d00b45c6ddf9ff3c8b6a43b',
  'parseProviderQuotaObservation | observation: 256 windows': 'accepted 3903569e8977cd6707a08bdc',
  'parseProviderQuotaObservation | observation: 257 windows': 'accepted cc068f51eb3559ac2e6c28a7',
  'parseProviderQuotaObservation | observation: the observation as a class instance':
    'accepted 2ce37fdbf6c7cc4d2d2b7d98',
  'parseProviderQuotaObservation | observation: the observation with a symbol key': 'accepted 2ce37fdbf6c7cc4d2d2b7d98',
  'parseProviderQuotaObservation | observation: a list': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: a string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) + unknown key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: (root) + own __proto__ key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null': 'accepted e5edd3406f3f826cdf36d2e1',
  'parseProviderQuotaObservation | observation: codex: accountScope = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = the empty string':
    'accepted cc08e22efb270c1e1b74eafe',
  'parseProviderQuotaObservation | observation: codex: accountScope = "x"': 'accepted fcb672d92916274da7cc76f6',
  'parseProviderQuotaObservation | observation: codex: accountScope = " padded "': 'accepted deff0a6d2f6e48f607f16d52',
  'parseProviderQuotaObservation | observation: codex: accountScope = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = "x"': 'accepted d0176fdaea3449bf159bbcaf',
  'parseProviderQuotaObservation | observation: codex: machineId = " padded "': 'accepted 940e497e183da93ff7ad9e2a',
  'parseProviderQuotaObservation | observation: codex: machineId = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null': 'accepted adf171fc25c09716bd96f9dd',
  'parseProviderQuotaObservation | observation: codex: machineLabel = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = the empty string':
    'accepted 818f2109da7664c3e1ed1722',
  'parseProviderQuotaObservation | observation: codex: machineLabel = "x"': 'accepted 9ad071b9f0b9d4eca7321ca2',
  'parseProviderQuotaObservation | observation: codex: machineLabel = " padded "': 'accepted caa7a339d7b6108015d8d70c',
  'parseProviderQuotaObservation | observation: codex: machineLabel = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null': 'accepted 2d41263d3a524d129c3bfb35',
  'parseProviderQuotaObservation | observation: codex: plan = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = the empty string': 'accepted 54064fd78a9562efa2961d3c',
  'parseProviderQuotaObservation | observation: codex: plan = "x"': 'accepted af068d3119d26a645d89b420',
  'parseProviderQuotaObservation | observation: codex: plan = " padded "': 'accepted 328cec8e06c02236a305406d',
  'parseProviderQuotaObservation | observation: codex: plan = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = "x"': 'accepted a053a59ae7167851336a7f82',
  'parseProviderQuotaObservation | observation: codex: providerKey = " padded "': 'accepted 30abefab770e37c10f9b4193',
  'parseProviderQuotaObservation | observation: codex: providerKey = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = "x"': 'accepted f9aed90b96caceb2da48a884',
  'parseProviderQuotaObservation | observation: codex: providerLabel = " padded "': 'accepted 0e9ef44d5b3f172bcff81e42',
  'parseProviderQuotaObservation | observation: codex: providerLabel = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source + unknown key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source + own __proto__ key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = "x"': 'accepted 4a3d1f5f29e7854b5433feaf',
  'parseProviderQuotaObservation | observation: codex: source.key = " padded "': 'accepted fad2ffc4f90ba77343c02f43',
  'parseProviderQuotaObservation | observation: codex: source.key = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows = null': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = undefined': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = true': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = 0': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = -0': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = -1': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = 1.5': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = NaN': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = Infinity': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = MAX_SAFE_INTEGER + 1':
    'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = the empty string': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = "x"': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = " padded "': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = an empty array': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows = an empty object': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows removed': 'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: windows with a leading hole':
    'accepted 88c777903e44edb64d70437e',
  'parseProviderQuotaObservation | observation: codex: windows with its first element repeated':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 + unknown key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 + own __proto__ key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = true': 'accepted 03e58c32258c0f64c0724605',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.blocked removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = null': 'accepted 1c873a7faf2139d983a0f49d',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = "x"': 'accepted e0ff42b15489e11b46d65ada',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = " padded "':
    'accepted 7539f48f0aaa6cf809bd5a33',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.group removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = "x"': 'accepted e716a3ae1cb2c518285525b2',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = " padded "': 'accepted 7475eb108a3a48eb03df696d',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.id removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = "x"': 'accepted 8bdca5c4ee70f5327fcd60ad',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = " padded "':
    'accepted da04b816455933488d69610e',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.label removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = null':
    'accepted 445e7cfb5bcdf865fa9b2751',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = -0':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = -1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = 1.5':
    'accepted b8753dc47216966c64f6ee25',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = NaN':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = MAX_SAFE_INTEGER + 1':
    'accepted 62e329b65e6bade7ea63b39f',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = "x"':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.limitSeconds removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = null':
    'accepted cfcc5b701b92e0e8b0499a0c',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = 0':
    'accepted 728ea24a84f2f90b780c3c2c',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = -0':
    'accepted 8bea975f64c60e4982261bbe',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = -1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = 1.5':
    'accepted c80adf5454f11ef3958d16bc',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = NaN':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = "x"':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.remainingPercent removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = null': 'accepted 8c604353af56037a0904ce00',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.resetsAt removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.scope removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = null':
    'accepted c644000fb77a39bc1fdc813b',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = 0': 'accepted adcb05fb3561fe87ab4453c1',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = -0': 'accepted 5906b7f588024e745d5cde50',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = 1.5':
    'accepted 310dca0466dbffaf61b714f4',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = NaN':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = "x"':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0.usedPercent removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 + unknown key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1 + own __proto__ key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = true': 'accepted f8e6099c1d16522163485df6',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.blocked removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = null': 'accepted 380a866e322df2edc960acda',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = "x"': 'accepted fcb625b3fcb0346d4a52b934',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = " padded "':
    'accepted 59806ee77087343b8df9eb40',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.group removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = "x"': 'accepted f494f3e625daba38e2ba6fdd',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = " padded "': 'accepted 66cc340742ed0ccc74af60a1',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.id removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = "x"': 'accepted 51dfbb49fdb4143e83dbc4ab',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = " padded "':
    'accepted d4ee4db23b7cefa32f63cc99',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.label removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = null':
    'accepted f4d3a4594898439bf5ff0aa6',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = -0':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = -1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = 1.5':
    'accepted 4c0fddde1061f52e3b083496',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = NaN':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = MAX_SAFE_INTEGER + 1':
    'accepted 3f295b84ceafa2236945542c',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = "x"':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.limitSeconds removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = null':
    'accepted c8212cafb95e6500ee87c8ca',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = 0':
    'accepted 5f9dec693e84cf8c9f45359b',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = -0':
    'accepted 7da9e37021686ec27b8e3cf7',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = -1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = 1.5':
    'accepted 76c948656ccabfe2783bb36d',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = NaN':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = "x"':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.remainingPercent removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = null': 'accepted 3f2c483c320569572230957f',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.resetsAt removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.scope removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = null':
    'accepted a4535fc155480b51b9d3fde7',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = 0': 'accepted 6c5d0a783c574367a4591d14',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = -0': 'accepted f53efa6564b83e892117c940',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = 1.5':
    'accepted f0b6d7e8f9fcf932fbff1045',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = NaN':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = "x"':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.1.usedPercent removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) + unknown key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: (root) + own __proto__ key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope = the empty string':
    'accepted 0b8e375c74d8f00c824036a8',
  'parseProviderQuotaObservation | observation: claude: accountScope = "x"': 'accepted 5dad2c743c117d73f0d5861d',
  'parseProviderQuotaObservation | observation: claude: accountScope = " padded "': 'accepted 095f83ecae01487658a5afc2',
  'parseProviderQuotaObservation | observation: claude: accountScope = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: accountScope removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = "x"': 'accepted 39ea4edd0bf6ce2bd81e455a',
  'parseProviderQuotaObservation | observation: claude: machineId = " padded "': 'accepted 7a3e1edde98be2bf77e16f02',
  'parseProviderQuotaObservation | observation: claude: machineId = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineId removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel = the empty string':
    'accepted 5984820ef63276897224ea54',
  'parseProviderQuotaObservation | observation: claude: machineLabel = "x"': 'accepted 4e7151e9201bccc4f372a2af',
  'parseProviderQuotaObservation | observation: claude: machineLabel = " padded "': 'accepted fec088524308fe7a9599e484',
  'parseProviderQuotaObservation | observation: claude: machineLabel = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: machineLabel removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: observedAt removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan = the empty string': 'accepted dce407543a3cab03d428ed69',
  'parseProviderQuotaObservation | observation: claude: plan = "x"': 'accepted eb4366eca5e60d5c2558f27f',
  'parseProviderQuotaObservation | observation: claude: plan = " padded "': 'accepted fe3bd74ba11827ce3c631a80',
  'parseProviderQuotaObservation | observation: claude: plan = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: plan removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = null':
    'accepted e81ee64c6998a7ac0f12cb01',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerGeneratedAt removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = "x"': 'accepted 6b81a84711a7d39a9d54abd2',
  'parseProviderQuotaObservation | observation: claude: providerKey = " padded "': 'accepted ca2e825f0d99f4e6a863b8b0',
  'parseProviderQuotaObservation | observation: claude: providerKey = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerKey removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = "x"': 'accepted ca0f50e8731a9a4d2f9a6c7b',
  'parseProviderQuotaObservation | observation: claude: providerLabel = " padded "':
    'accepted 5dfa69ad78aa15879160e15a',
  'parseProviderQuotaObservation | observation: claude: providerLabel = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: providerLabel removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source + unknown key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: source + own __proto__ key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: state removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: claude: windows = null': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = undefined': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = true': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = 0': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = -0': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = -1': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = 1.5': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = NaN': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = Infinity': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = MAX_SAFE_INTEGER + 1':
    'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = the empty string':
    'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = "x"': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = " padded "': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows = an empty object': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows removed': 'accepted b3ad8fe4202e791d030de8ec',
  'parseProviderQuotaObservation | observation: claude: windows with a leading hole':
    'accepted c00c50e830b5e087d2ef0fbc',
  'parseProviderQuotaObservation | observation: opencode: (root) = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) + unknown key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: (root) + own __proto__ key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope = null': 'accepted 914422183b86be920930e747',
  'parseProviderQuotaObservation | observation: opencode: accountScope = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope = "x"': 'accepted 292a20759d34c35e1ca8d0f8',
  'parseProviderQuotaObservation | observation: opencode: accountScope = " padded "':
    'accepted 2ed2b42a53968677ab45c8bb',
  'parseProviderQuotaObservation | observation: opencode: accountScope = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: accountScope removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = "x"': 'accepted 95c5d9b334958be1080f2c5a',
  'parseProviderQuotaObservation | observation: opencode: machineId = " padded "': 'accepted c5c1a751b38a5d8f2362fd9b',
  'parseProviderQuotaObservation | observation: opencode: machineId = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineId removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = null': 'accepted f8b4366ed203bce760701681',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = the empty string':
    'accepted bdbed4b822ae89b8f3a73583',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = "x"': 'accepted 7f432d9e2839b0b170aca75e',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = " padded "':
    'accepted bdf45c92e00249e8d33ee62b',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: machineLabel removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: observedAt removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan = null': 'accepted 904ce54e1665c376b9f841a0',
  'parseProviderQuotaObservation | observation: opencode: plan = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan = the empty string': 'accepted ce734a6d4d6f1a56fa7fc3e8',
  'parseProviderQuotaObservation | observation: opencode: plan = "x"': 'accepted fc026b1f59c7faba05ce844f',
  'parseProviderQuotaObservation | observation: opencode: plan = " padded "': 'accepted b757984ada89ee8ac3ba021e',
  'parseProviderQuotaObservation | observation: opencode: plan = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: plan removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = -0':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = -1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = 1.5':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = NaN':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = "x"':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerGeneratedAt removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = "x"': 'accepted 4328a22e39fc66e8854d8f45',
  'parseProviderQuotaObservation | observation: opencode: providerKey = " padded "':
    'accepted e6abb0ee284f064c12aed87e',
  'parseProviderQuotaObservation | observation: opencode: providerKey = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerKey removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = "x"': 'accepted a6f072047218a94783d3579a',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = " padded "':
    'accepted 3699f18c5a8afa938b64307f',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: providerLabel removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source + unknown key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source + own __proto__ key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.confidence removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = "x"': 'accepted 0c6cb12f0203196d5a233a9a',
  'parseProviderQuotaObservation | observation: opencode: source.key = " padded "': 'accepted 8f0a523c009a049fd68c8122',
  'parseProviderQuotaObservation | observation: opencode: source.key = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.key removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: source.mode removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: state removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows = null': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = undefined': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = true': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = 0': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = -0': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = -1': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = 1.5': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = NaN': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = Infinity': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = MAX_SAFE_INTEGER + 1':
    'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = the empty string':
    'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = "x"': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = " padded "': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = an empty array':
    'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows = an empty object':
    'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows removed': 'accepted 655ad958c281518c9fcdee5c',
  'parseProviderQuotaObservation | observation: opencode: windows with a leading hole':
    'accepted dcdafef9d6f2db544ea41f35',
  'parseProviderQuotaObservation | observation: opencode: windows with its first element repeated':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 + unknown key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0 + own __proto__ key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.blocked removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = "x"': 'accepted dee0023ce71d02f2f4adbdc3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = " padded "':
    'accepted 7fd1329cb84d067038c7da33',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.group removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = "x"': 'accepted c7f9b50f51267d56df98e5ab',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = " padded "':
    'accepted e2ebf9641989ffb91fbf57f9',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.id removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = "x"': 'accepted c61a2ece2904cc85b209ff92',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = " padded "':
    'accepted 0bef6b065275624696df6024',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.label removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = 0':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = -0':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = -1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = 1.5':
    'accepted c3542cf633d7a7bbbecdb5c4',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = NaN':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = MAX_SAFE_INTEGER + 1':
    'accepted 230d1a21cfe31ba812019ba3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = "x"':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.limitSeconds removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = null':
    'accepted 4d91c20425fbdfad04e230e4',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = -0':
    'accepted f751af9cd725770fc48c14a3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = -1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = 1.5':
    'accepted 05db718ac2499acc195fadb0',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = NaN':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = "x"':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.remainingPercent removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = 1.5':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = NaN':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = "x"':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.resetsAt removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.scope removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = null':
    'accepted a26a36ac09cb8a0b9749654d',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = undefined':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = true':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = 0':
    'accepted 1423bc4819ac446225972f10',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = -0':
    'accepted 1acd854bdb3fd0da61b9b3f4',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = -1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = 1.5':
    'accepted b8484a69264f682b6c36b97e',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = NaN':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = Infinity':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = the empty string':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = "x"':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = " padded "':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = an empty array':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent = an empty object':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: opencode: windows.0.usedPercent removed':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and machineId = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and machineLabel = null':
    'accepted 771965eaecbcf990978472ba',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and observedAt = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and plan = null':
    'accepted ac1ea13a82978c92c6c79c56',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and providerGeneratedAt = null':
    'accepted e5edd3406f3f826cdf36d2e1',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and providerKey = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and providerLabel = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and source = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and source + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and source.confidence = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and source.key = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and source.mode = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and windows = null':
    'accepted 8d86f91a675fc9f0591dcb47',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: accountScope = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and machineLabel = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and observedAt = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and plan = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and providerGeneratedAt = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and providerKey = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and providerLabel = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and source = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and source + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and source.confidence = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and source.key = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and source.mode = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and windows = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineId = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and observedAt = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and plan = null':
    'accepted aa2c374f847459c0eaa4ca34',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and providerGeneratedAt = null':
    'accepted adf171fc25c09716bd96f9dd',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and providerKey = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and providerLabel = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and source = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and source + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and source.confidence = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and source.key = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and source.mode = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and windows = null':
    'accepted c6e1f6a98ebec3f390d7b713',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: machineLabel = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and plan = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and providerGeneratedAt = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and providerKey = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and providerLabel = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and source = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and source + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and source.confidence = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and source.key = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and source.mode = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and windows = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: observedAt = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and providerGeneratedAt = null':
    'accepted 2d41263d3a524d129c3bfb35',
  'parseProviderQuotaObservation | observation: codex: plan = null and providerKey = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and providerLabel = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and source = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and source + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and source.confidence = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and source.key = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and source.mode = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and windows = null':
    'accepted ec1f0e997860d711bd56093b',
  'parseProviderQuotaObservation | observation: codex: plan = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: plan = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and providerKey = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and providerLabel = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and source = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and source + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and source.confidence = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and source.key = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and source.mode = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and windows = null':
    'accepted 5dedeabc5aad92f4b7f1f5e6',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerGeneratedAt = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and providerLabel = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and source = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and source + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and source.confidence = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and source.key = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and source.mode = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and windows = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerKey = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null and source = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null and source + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null and source.confidence = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null and source.key = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null and source.mode = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null and windows = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: providerLabel = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = null and windows = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = null and source.key = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = null and source.mode = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = null and windows = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.confidence = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = null and source.mode = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = null and windows = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.key = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = null and state = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = null and windows = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: source.mode = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = null and windows = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = null and windows.0 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = null and windows.0 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: state = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = null and windows.1 = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseProviderQuotaObservation | observation: codex: windows.0 = null and windows.1 + unknown key':
    'accepted 74234e98afe7498fb5daf1f3',
};

const QUOTA_HISTORY_OUTCOMES: Readonly<Record<string, string>> = {
  // Differs from the hand guard, which threw: base answer 'refused TypeError: No default value'.
  'parseProviderQuotaHistoryResult | coverage with sourceConfidence as an object whose toString is a string':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  // Differs from the hand guard, which threw: base answer 'refused TypeError: No default value'.
  'parseProviderQuotaHistoryResult | a point source confidence as an object whose toString is null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  // Differs from the hand guard, which threw: base answer 'refused TypeError: No default value'.
  'parseProviderQuotaHistoryResult | coverage with sourceConfidence unreadable and skipped -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | a point with limitSeconds 0':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryRequest | valid': 'accepted 3118b556e42b26f24ff7481a',
  'parseProviderQuotaHistoryRequest | only the range': 'accepted b7fce285ac39b0316a6485ac',
  'parseProviderQuotaHistoryRequest | maximumPoints absent': 'accepted eaa190f9b7eb1e32ab67e5cb',
  'parseProviderQuotaHistoryRequest | maximumPoints undefined': 'accepted eaa190f9b7eb1e32ab67e5cb',
  'parseProviderQuotaHistoryRequest | maximumPoints null': 'accepted eaa190f9b7eb1e32ab67e5cb',
  'parseProviderQuotaHistoryRequest | maximumPoints at 2': 'accepted cb4eef11edc05fee9ed8774e',
  'parseProviderQuotaHistoryRequest | maximumPoints at 1':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | maximumPoints at its maximum': 'accepted eb77731b5dedca431f9997e4',
  'parseProviderQuotaHistoryRequest | maximumPoints over its maximum':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | maximumPoints fractional':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | maximumPoints -0':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | maximumPoints as text':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | maximumPoints unsafe':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | machineId padded': 'accepted 3118b556e42b26f24ff7481a',
  'parseProviderQuotaHistoryRequest | machineId blank':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | machineId undefined': 'accepted 8e56c3a01cc85c2cd782482f',
  'parseProviderQuotaHistoryRequest | machineId null':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | providerKey padded': 'accepted 3118b556e42b26f24ff7481a',
  'parseProviderQuotaHistoryRequest | providerKey empty':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | providerKey undefined': 'accepted 0ad784432028e23deb243b79',
  'parseProviderQuotaHistoryRequest | from equal to': 'accepted a1ca0e93d6862a9f979a175a',
  'parseProviderQuotaHistoryRequest | from after to':
    'refused ProviderQuotaValidationError: Quota history from must not be after to',
  'parseProviderQuotaHistoryRequest | from after to and a bad maximumPoints':
    'refused ProviderQuotaValidationError: Quota history from must not be after to',
  'parseProviderQuotaHistoryRequest | from without milliseconds':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | to with an offset':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | from absent':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | to as a Date':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | a bad maximumPoints and a blank machineId':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | an unknown key':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | an unknown key and a bad range':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | a class instance': 'accepted 3118b556e42b26f24ff7481a',
  'parseProviderQuotaHistoryRequest | a list':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | null':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = null':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = undefined':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = true':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = 0':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = -0':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = -1':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = 1.5':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = NaN':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = Infinity':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = MAX_SAFE_INTEGER + 1':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = the empty string':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = "x"':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = " padded "':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = an empty array':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) = an empty object':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) + unknown key':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: (root) + own __proto__ key':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = null':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = undefined':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = true':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = 0':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = -0':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = -1':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = 1.5':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = NaN':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = Infinity':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = MAX_SAFE_INTEGER + 1':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = the empty string':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = "x"':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = " padded "':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = an empty array':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from = an empty object':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: from removed':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: machineId = null':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId = undefined': 'accepted 8e56c3a01cc85c2cd782482f',
  'parseProviderQuotaHistoryRequest | request: machineId = true':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId = 0':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId = -0':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId = -1':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId = 1.5':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId = NaN':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId = Infinity':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId = MAX_SAFE_INTEGER + 1':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId = the empty string':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId = "x"': 'accepted 47eb50ee001936b8999d571d',
  'parseProviderQuotaHistoryRequest | request: machineId = " padded "': 'accepted 378ad29c5a70fa21ed2f71e0',
  'parseProviderQuotaHistoryRequest | request: machineId = an empty array':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId = an empty object':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: machineId removed': 'accepted 8e56c3a01cc85c2cd782482f',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = null': 'accepted eaa190f9b7eb1e32ab67e5cb',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = undefined': 'accepted eaa190f9b7eb1e32ab67e5cb',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = true':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = 0':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = -0':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = -1':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = 1.5':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = NaN':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = Infinity':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = MAX_SAFE_INTEGER + 1':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = the empty string':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = "x"':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = " padded "':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = an empty array':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints = an empty object':
    'refused ProviderQuotaValidationError: Quota history maximumPoints must be between 2 and 5000',
  'parseProviderQuotaHistoryRequest | request: maximumPoints removed': 'accepted eaa190f9b7eb1e32ab67e5cb',
  'parseProviderQuotaHistoryRequest | request: providerKey = null':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey = undefined': 'accepted 0ad784432028e23deb243b79',
  'parseProviderQuotaHistoryRequest | request: providerKey = true':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey = 0':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey = -0':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey = -1':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey = 1.5':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey = NaN':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey = Infinity':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey = MAX_SAFE_INTEGER + 1':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey = the empty string':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey = "x"': 'accepted cf541fcb7aa04942449b3de0',
  'parseProviderQuotaHistoryRequest | request: providerKey = " padded "': 'accepted 96910124aaec3652eca996ae',
  'parseProviderQuotaHistoryRequest | request: providerKey = an empty array':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey = an empty object':
    'refused ProviderQuotaValidationError: Quota history filters must be non-empty strings',
  'parseProviderQuotaHistoryRequest | request: providerKey removed': 'accepted 0ad784432028e23deb243b79',
  'parseProviderQuotaHistoryRequest | request: to = null':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = undefined':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = true':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = 0':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = -0':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = -1':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = 1.5':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = NaN':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = Infinity':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = MAX_SAFE_INTEGER + 1':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = the empty string':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = "x"':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = " padded "':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = an empty array':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to = an empty object':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryRequest | request: to removed':
    'refused ProviderQuotaValidationError: Quota history requires valid from and to timestamps',
  'parseProviderQuotaHistoryResult | valid': 'accepted 22d5e07d5e0ae45e4d44de0e',
  'parseProviderQuotaHistoryResult | empty': 'accepted e2eb2e32bff479dc00d2fba0',
  'parseProviderQuotaHistoryResult | truncated with skipped rows': 'accepted 70384aa648fe1c28375c3e7b',
  'parseProviderQuotaHistoryResult | skipped unsafe':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | skipped -0': 'accepted c91e7b72049580e80ed6afd0',
  'parseProviderQuotaHistoryResult | a point with usedPercent at 100': 'accepted 8634a55acf47ed597a9563af',
  'parseProviderQuotaHistoryResult | a point with usedPercent over 100':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | a point with usedPercent NaN':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | a point with usedPercent Infinity':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | a point with limitSeconds Infinity': 'accepted 4ef383f5e93010fcef60d5e5',
  'parseProviderQuotaHistoryResult | a point with a padded group': 'accepted 6bad28c521c57d9fb9189454',
  'parseProviderQuotaHistoryResult | a point with an empty accountScope': 'accepted 08f94aabce45520762633467',
  'parseProviderQuotaHistoryResult | a point with a non-canonical first observation':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | a point source with an extra key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | points with a hole': 'accepted 8a34198f200178cf6ebf0774',
  'parseProviderQuotaHistoryResult | points of one hole': 'accepted e8c5080e39f1be8a84693cd9',
  'parseProviderQuotaHistoryResult | coverage with a hole': 'accepted 5a822fe7f751d84fb791ec36',
  'parseProviderQuotaHistoryResult | latest with a hole': 'accepted 35ff3d64128b572f6a5fa5a6',
  'parseProviderQuotaHistoryResult | coverage with largestGapMs fractional': 'accepted 1e176fba236bb33b5cdcd201',
  'parseProviderQuotaHistoryResult | coverage with pointCount fractional':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | coverage with pointCount unsafe':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | coverage with an unknown sourceConfidence':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | coverage with sourceConfidence as a list': 'accepted 2981166a0d530c6839f26255',
  'parseProviderQuotaHistoryResult | latest provider without optional fields': 'accepted 2a1c3ba52e1c669dc24cf42a',
  'parseProviderQuotaHistoryResult | latest not a list':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | points not a list':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | generatedAt non-canonical':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | truncated as 0':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | a class instance': 'accepted 22d5e07d5e0ae45e4d44de0e',
  'parseProviderQuotaHistoryResult | result: (root) = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: (root) = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: (root) = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: (root) = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: (root) = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: (root) = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: (root) + unknown key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: (root) + own __proto__ key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage with a leading hole': 'accepted 5a822fe7f751d84fb791ec36',
  'parseProviderQuotaHistoryResult | result: coverage with its first element repeated':
    'accepted 80fced3bf701b03a6500c8bd',
  'parseProviderQuotaHistoryResult | result: coverage.0 = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0 = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0 = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0 = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0 = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0 = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0 + unknown key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0 + own __proto__ key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.accountScope = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.accountScope = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.accountScope = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.accountScope = "x"': 'accepted 372c35c7b1b96aa7f9130acf',
  'parseProviderQuotaHistoryResult | result: coverage.0.accountScope = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.accountScope removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.firstObservedAt = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.firstObservedAt = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.firstObservedAt = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.firstObservedAt = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.firstObservedAt = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.firstObservedAt = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.firstObservedAt removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.largestGapMs = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.largestGapMs = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.largestGapMs = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.largestGapMs = 1.5': 'accepted 1e176fba236bb33b5cdcd201',
  'parseProviderQuotaHistoryResult | result: coverage.0.largestGapMs = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.largestGapMs = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.largestGapMs removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.lastObservedAt = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.lastObservedAt = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.lastObservedAt = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.lastObservedAt = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.lastObservedAt = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.lastObservedAt = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.lastObservedAt removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.machineId = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.machineId = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.machineId = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.machineId = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.machineId = "x"': 'accepted d1d59fc7145c1b9658a0bf43',
  'parseProviderQuotaHistoryResult | result: coverage.0.machineId = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.machineId removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.pointCount = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.pointCount = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.pointCount = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.pointCount = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.pointCount = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.pointCount = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.pointCount removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.providerKey = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.providerKey = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.providerKey = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.providerKey = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.providerKey = "x"': 'accepted 0e28b40403ad716e7a1b0733',
  'parseProviderQuotaHistoryResult | result: coverage.0.providerKey = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.providerKey removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceConfidence = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceConfidence = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceConfidence = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceConfidence = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceConfidence = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceConfidence = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceConfidence removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceKey = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceKey = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceKey = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceKey = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceKey = "x"': 'accepted 58d9f4b9fe874a7639b8e87b',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceKey = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.sourceKey removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.windowId = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.windowId = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.windowId = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.windowId = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.windowId = "x"': 'accepted 3b35343f7103f22237a7812b',
  'parseProviderQuotaHistoryResult | result: coverage.0.windowId = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: coverage.0.windowId removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: generatedAt = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: generatedAt = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: generatedAt = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: generatedAt = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: generatedAt = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: generatedAt = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: generatedAt removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest with a leading hole': 'accepted 35ff3d64128b572f6a5fa5a6',
  'parseProviderQuotaHistoryResult | result: latest with its first element repeated':
    'accepted 69f9c649d1f5e6a259b1b74d',
  'parseProviderQuotaHistoryResult | result: latest.0 = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0 = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0 = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0 = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0 = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0 = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0 + unknown key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0 + own __proto__ key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.generatedAt = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.generatedAt = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.generatedAt = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.generatedAt = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.generatedAt = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.generatedAt = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.generatedAt removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.key = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.key = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.key = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.key = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.key = "x"': 'accepted 0db17c00b48f38140a7c80bb',
  'parseProviderQuotaHistoryResult | result: latest.0.key = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.key removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.label = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.label = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.label = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.label = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.label = "x"': 'accepted 02b745023a5fa54a20b92582',
  'parseProviderQuotaHistoryResult | result: latest.0.label = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.label removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.machineId = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.machineId = undefined': 'accepted 77cb7d66e35c8f22ef0a0210',
  'parseProviderQuotaHistoryResult | result: latest.0.machineId = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.machineId = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.machineId = "x"': 'accepted 7b59274ffd1906d8722a6f42',
  'parseProviderQuotaHistoryResult | result: latest.0.machineId = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.machineId removed': 'accepted 7bd15096f06d1d36deda1f19',
  'parseProviderQuotaHistoryResult | result: latest.0.machineLabel = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.machineLabel = undefined': 'accepted 9962c3bcd7c6003cc7fa7fab',
  'parseProviderQuotaHistoryResult | result: latest.0.machineLabel = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.machineLabel = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.machineLabel = "x"': 'accepted 8f582eb8bfa1881667986f2d',
  'parseProviderQuotaHistoryResult | result: latest.0.machineLabel = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.machineLabel removed': 'accepted 4818e4dc2e5886e8ee8980a3',
  'parseProviderQuotaHistoryResult | result: latest.0.plan = null': 'accepted a5cb2b6b516b336f14cd40e2',
  'parseProviderQuotaHistoryResult | result: latest.0.plan = undefined': 'accepted d14946c4c59a1f71a6e6a65a',
  'parseProviderQuotaHistoryResult | result: latest.0.plan = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.plan = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.plan = "x"': 'accepted 8ae50cd50f1ac98c39ec50ba',
  'parseProviderQuotaHistoryResult | result: latest.0.plan = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.plan removed': 'accepted cce9c0ea022089837f7c6056',
  'parseProviderQuotaHistoryResult | result: latest.0.source = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.source = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.source = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.source = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.source = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.source = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.source removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.state = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.state = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.state = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.state = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.state = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.state = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.state removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.windows = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.windows = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.windows = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.windows = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.windows = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.windows = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.windows removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: latest.0.windows with a leading hole': 'accepted 6f7d29dc9b8c23edc9737acb',
  'parseProviderQuotaHistoryResult | result: latest.0.windows with its first element repeated':
    'accepted a162a00e6dc6eecda1d38303',
  'parseProviderQuotaHistoryResult | result: points = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points with a leading hole': 'accepted 5ae83640797a3d248f109cf3',
  'parseProviderQuotaHistoryResult | result: points with its first element repeated':
    'accepted 0350c87b266db3d8c0b3e843',
  'parseProviderQuotaHistoryResult | result: points.0 = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0 = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0 = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0 = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0 = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0 = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0 + unknown key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0 + own __proto__ key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.accountScope = null': 'accepted a10d6d8c5c4e39707c3be8e4',
  'parseProviderQuotaHistoryResult | result: points.0.accountScope = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.accountScope = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.accountScope = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.accountScope = "x"': 'accepted e65c66f6d34e5c126ef647ed',
  'parseProviderQuotaHistoryResult | result: points.0.accountScope = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.accountScope removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.blocked = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.blocked = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.blocked = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.blocked = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.blocked = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.blocked = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.blocked removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.firstObservedAt = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.firstObservedAt = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.firstObservedAt = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.firstObservedAt = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.firstObservedAt = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.firstObservedAt = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.firstObservedAt removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.group = null': 'accepted 2fef9d955a755dab68f54575',
  'parseProviderQuotaHistoryResult | result: points.0.group = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.group = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.group = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.group = "x"': 'accepted 7cd85d3111158f6e5d31068c',
  'parseProviderQuotaHistoryResult | result: points.0.group = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.group removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.lastObservedAt = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.lastObservedAt = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.lastObservedAt = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.lastObservedAt = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.lastObservedAt = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.lastObservedAt = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.lastObservedAt removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.limitSeconds = null': 'accepted 86e5ac558bf122045d42ff66',
  'parseProviderQuotaHistoryResult | result: points.0.limitSeconds = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.limitSeconds = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.limitSeconds = 1.5': 'accepted 1418bf9f955ff082e1bf1c51',
  'parseProviderQuotaHistoryResult | result: points.0.limitSeconds = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.limitSeconds = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.limitSeconds removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.machineId = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.machineId = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.machineId = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.machineId = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.machineId = "x"': 'accepted 252296f3558f8abfde54a760',
  'parseProviderQuotaHistoryResult | result: points.0.machineId = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.machineId removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.machineLabel = null': 'accepted 23b48397d7dc1e9ae8b564a1',
  'parseProviderQuotaHistoryResult | result: points.0.machineLabel = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.machineLabel = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.machineLabel = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.machineLabel = "x"': 'accepted f93e8d2aa05f5fbfc63f3434',
  'parseProviderQuotaHistoryResult | result: points.0.machineLabel = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.machineLabel removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerKey = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerKey = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerKey = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerKey = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerKey = "x"': 'accepted 8a7e2d0f57423c6344fc4961',
  'parseProviderQuotaHistoryResult | result: points.0.providerKey = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerKey removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerLabel = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerLabel = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerLabel = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerLabel = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerLabel = "x"': 'accepted 07256211c6a7ada986410a02',
  'parseProviderQuotaHistoryResult | result: points.0.providerLabel = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.providerLabel removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.resetAt = null': 'accepted 36a6a440b58c5eff17082b65',
  'parseProviderQuotaHistoryResult | result: points.0.resetAt = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.resetAt = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.resetAt = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.resetAt = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.resetAt = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.resetAt removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.source = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.source = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.source = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.source = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.source = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.source = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.source removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.source + unknown key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.source + own __proto__ key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.usedPercent = null': 'accepted 910229477b09b867fc301b61',
  'parseProviderQuotaHistoryResult | result: points.0.usedPercent = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.usedPercent = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.usedPercent = 1.5': 'accepted cc3f27fca4ac408abf9e40d3',
  'parseProviderQuotaHistoryResult | result: points.0.usedPercent = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.usedPercent = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.usedPercent removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowId = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowId = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowId = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowId = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowId = "x"': 'accepted ac26fbace1b16969bc4c6b02',
  'parseProviderQuotaHistoryResult | result: points.0.windowId = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowId removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowLabel = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowLabel = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowLabel = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowLabel = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowLabel = "x"': 'accepted 4206820575b3e335f19265b8',
  'parseProviderQuotaHistoryResult | result: points.0.windowLabel = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.0.windowLabel removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1 = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1 = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1 = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1 = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1 = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1 = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1 + unknown key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1 + own __proto__ key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.accountScope = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.accountScope = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.accountScope = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.accountScope = "x"': 'accepted 5c823e349f04e760df342a0b',
  'parseProviderQuotaHistoryResult | result: points.1.accountScope = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.accountScope removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.blocked = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.blocked = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.blocked = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.blocked = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.blocked = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.blocked = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.blocked removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.firstObservedAt = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.firstObservedAt = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.firstObservedAt = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.firstObservedAt = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.firstObservedAt = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.firstObservedAt = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.firstObservedAt removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.group = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.group = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.group = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.group = "x"': 'accepted 7db8fce53f9e2829a7007b24',
  'parseProviderQuotaHistoryResult | result: points.1.group = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.group removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.lastObservedAt = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.lastObservedAt = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.lastObservedAt = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.lastObservedAt = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.lastObservedAt = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.lastObservedAt = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.lastObservedAt removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.limitSeconds = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.limitSeconds = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.limitSeconds = 1.5': 'accepted 762fba6a5cd60a0ad28896b9',
  'parseProviderQuotaHistoryResult | result: points.1.limitSeconds = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.limitSeconds = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.limitSeconds removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.machineId = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.machineId = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.machineId = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.machineId = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.machineId = "x"': 'accepted 2275a688a0bf6bb35f2fea8b',
  'parseProviderQuotaHistoryResult | result: points.1.machineId = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.machineId removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.machineLabel = null': 'accepted 7f6f9a893e26b8a41c235350',
  'parseProviderQuotaHistoryResult | result: points.1.machineLabel = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.machineLabel = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.machineLabel = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.machineLabel = "x"': 'accepted 1b99977d58ad9adec771182b',
  'parseProviderQuotaHistoryResult | result: points.1.machineLabel = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.machineLabel removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerKey = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerKey = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerKey = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerKey = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerKey = "x"': 'accepted 37998ca435ad5e4ef690d33a',
  'parseProviderQuotaHistoryResult | result: points.1.providerKey = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerKey removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerLabel = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerLabel = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerLabel = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerLabel = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerLabel = "x"': 'accepted 4300d4ef3249ea13301c7e3b',
  'parseProviderQuotaHistoryResult | result: points.1.providerLabel = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.providerLabel removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.resetAt = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.resetAt = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.resetAt = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.resetAt = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.resetAt = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.resetAt removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.source = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.source = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.source = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.source = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.source = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.source = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.source removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.source + unknown key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.source + own __proto__ key':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.usedPercent = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.usedPercent = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.usedPercent = 1.5': 'accepted eb6ef62f356d6468a668f3aa',
  'parseProviderQuotaHistoryResult | result: points.1.usedPercent = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.usedPercent = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.usedPercent removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowId = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowId = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowId = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowId = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowId = "x"': 'accepted 5a95bf20cad80d13ccb6f078',
  'parseProviderQuotaHistoryResult | result: points.1.windowId = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowId removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowLabel = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowLabel = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowLabel = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowLabel = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowLabel = "x"': 'accepted 1db22f3328370627825de6c7',
  'parseProviderQuotaHistoryResult | result: points.1.windowLabel = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: points.1.windowLabel removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: skipped = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: skipped = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: skipped = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: skipped = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: skipped = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: skipped = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: skipped removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: truncated = null':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: truncated = undefined':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: truncated = -1':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: truncated = 1.5':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: truncated = "x"':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: truncated = an empty object':
    'refused ProviderQuotaValidationError: Invalid quota history result',
  'parseProviderQuotaHistoryResult | result: truncated removed':
    'refused ProviderQuotaValidationError: Invalid quota history result',
};

const EXECUTOR_OBSERVATION_OUTCOMES: Readonly<Record<string, string>> = {
  'parseExecutorObservation | a harness outside the vocabulary': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | the observation with a symbol key': 'accepted d67ae4b23a60c3f5fa5e701f',
  'parseExecutorObservation | valid': 'accepted d67ae4b23a60c3f5fa5e701f',
  'parseExecutorObservation | legacy without authMethod and fingerprint': 'accepted 4cb8f63643f717af1d48351e',
  'parseExecutorObservation | claude-code logged-in observed': 'accepted e219715193c9b91da68c206f',
  'parseExecutorObservation | claude-code logged-in unavailable': 'accepted f8e63fc5277080199a7ccf21',
  'parseExecutorObservation | claude-code logged-in timeout': 'accepted 8d8cb69091e730ba5ec79a47',
  'parseExecutorObservation | claude-code logged-in invalid': 'accepted 61113ae92fa0fbbb11f1e4b2',
  'parseExecutorObservation | claude-code logged-out observed': 'accepted a57feb5febc46d02265c6b4e',
  'parseExecutorObservation | claude-code logged-out unavailable': 'accepted db4c2d389bbb6eaaeaabb916',
  'parseExecutorObservation | claude-code logged-out timeout': 'accepted 6d2e88e1e80fd3791dc578c9',
  'parseExecutorObservation | claude-code logged-out invalid': 'accepted f503b11f3d301043e10ae723',
  'parseExecutorObservation | claude-code unknown observed': 'accepted 2f9d73c539271cabf8efd2e2',
  'parseExecutorObservation | claude-code unknown unavailable': 'accepted 6342a11942315f2e998d6407',
  'parseExecutorObservation | claude-code unknown timeout': 'accepted 2604f550e16c7e6198f38c23',
  'parseExecutorObservation | claude-code unknown invalid': 'accepted bf41a2067b61e5c554a85315',
  'parseExecutorObservation | codex logged-in observed': 'accepted d67ae4b23a60c3f5fa5e701f',
  'parseExecutorObservation | codex logged-in unavailable': 'accepted fc613f610cb740beb2f471b8',
  'parseExecutorObservation | codex logged-in timeout': 'accepted 4f2405378906e6906e7bfd44',
  'parseExecutorObservation | codex logged-in invalid': 'accepted e991fdaba5f02da7b3a2e1e6',
  'parseExecutorObservation | codex logged-out observed': 'accepted cf9b04eb64e78f5e564bbb62',
  'parseExecutorObservation | codex logged-out unavailable': 'accepted b954d66001245391adeb261b',
  'parseExecutorObservation | codex logged-out timeout': 'accepted 283f7d2b687bddaf5100d636',
  'parseExecutorObservation | codex logged-out invalid': 'accepted 1fc14aad161db39a11296117',
  'parseExecutorObservation | codex unknown observed': 'accepted 641c1c72e8f6332cd42be477',
  'parseExecutorObservation | codex unknown unavailable': 'accepted db1d30dd9e160c2a8f1adace',
  'parseExecutorObservation | codex unknown timeout': 'accepted 60a0368c7673858b39145dfd',
  'parseExecutorObservation | codex unknown invalid': 'accepted a4d51d84b234184d70fe8648',
  'parseExecutorObservation | authMethod undefined': 'accepted 954fb315e1c950820fabe502',
  'parseExecutorObservation | authMethod null': 'accepted 954fb315e1c950820fabe502',
  'parseExecutorObservation | accountFingerprint undefined': 'accepted 4279e48c4e67598fcee7e7be',
  'parseExecutorObservation | accountFingerprint null': 'accepted 4279e48c4e67598fcee7e7be',
  'parseExecutorObservation | accountFingerprint uppercase': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | accountFingerprint one short': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | accountFingerprint one long': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | binaryPath undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | version undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | authEvidence at its bound': 'accepted d369a7c00110bb8dad09b6dc',
  'parseExecutorObservation | authEvidence over its bound': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | authEvidence padded': 'accepted 7e090d1d25f099554ce2c050',
  'parseExecutorObservation | authEvidence blank': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | authEvidence with a C0 control character': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | authEvidence with a C1 control character': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | authEvidence with a tab': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | authEvidence of astral characters at the UTF-16 bound':
    'accepted 89844d205d96c0441458e4a7',
  'parseExecutorObservation | authMethod at its bound': 'accepted e7f407e425fd0d5f0d9fa868',
  'parseExecutorObservation | authMethod over its bound': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | authMethod padded': 'accepted 0f2961397d83c12346a6b368',
  'parseExecutorObservation | authMethod blank': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | authMethod with a C0 control character': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | authMethod with a C1 control character': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | authMethod with a tab': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | authMethod of astral characters at the UTF-16 bound': 'accepted d74579933ca005ee71c45305',
  'parseExecutorObservation | binaryPath at its bound': 'accepted 5955122f9925d3a1463e69b3',
  'parseExecutorObservation | binaryPath over its bound': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | binaryPath padded': 'accepted 01b3509df47159c9680a105b',
  'parseExecutorObservation | binaryPath blank': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | binaryPath with a C0 control character': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | binaryPath with a C1 control character': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | binaryPath with a tab': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | binaryPath of astral characters at the UTF-16 bound': 'accepted d82845790723a8cc0d6c20fd',
  'parseExecutorObservation | version at its bound': 'accepted 6d7d2cdb28e4e215d4f5d65a',
  'parseExecutorObservation | version over its bound': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | version padded': 'accepted 9f8718fbe8c1b41762d8accd',
  'parseExecutorObservation | version blank': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | version with a C0 control character': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | version with a C1 control character': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | version with a tab': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | version of astral characters at the UTF-16 bound': 'accepted b0ecb5aa9a1c08c1024fbd11',
  'parseExecutorObservation | machineId at its bound': 'accepted 5af3ffef15ae9066cc91a0ba',
  'parseExecutorObservation | machineId over its bound': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | machineId padded': 'accepted 9585afc166afc1c528c9edb6',
  'parseExecutorObservation | machineId blank': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | machineId with a C0 control character': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | machineId with a C1 control character': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | machineId with a tab': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | machineId of astral characters at the UTF-16 bound': 'accepted 5cabd77c792cd25451d03f8f',
  'parseExecutorObservation | observedAt with an offset': 'accepted d67ae4b23a60c3f5fa5e701f',
  'parseExecutorObservation | observedAt without milliseconds': 'accepted d67ae4b23a60c3f5fa5e701f',
  'parseExecutorObservation | observedAt a date only': 'accepted 34dc7a4a5dd4c2662c431855',
  'parseExecutorObservation | observedAt free text': 'accepted d67ae4b23a60c3f5fa5e701f',
  'parseExecutorObservation | observedAt as a Date': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observedAt as epoch milliseconds': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observedAt unreadable': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | harness as a one-element list': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | an inherited harness name': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | a class instance': 'accepted d67ae4b23a60c3f5fa5e701f',
  'parseExecutorObservation | a list': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) + unknown key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: (root) + own __proto__ key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = null': 'accepted 4279e48c4e67598fcee7e7be',
  'parseExecutorObservation | observation: accountFingerprint = undefined': 'accepted 4279e48c4e67598fcee7e7be',
  'parseExecutorObservation | observation: accountFingerprint = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = MAX_SAFE_INTEGER + 1':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint removed': 'accepted 4279e48c4e67598fcee7e7be',
  'parseExecutorObservation | observation: authEvidence = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = "x"': 'accepted 100dd7530e4836b61d64b2df',
  'parseExecutorObservation | observation: authEvidence = " padded "': 'accepted e2b69ec9587fb48a42972ee3',
  'parseExecutorObservation | observation: authEvidence = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = null': 'accepted 954fb315e1c950820fabe502',
  'parseExecutorObservation | observation: authMethod = undefined': 'accepted 954fb315e1c950820fabe502',
  'parseExecutorObservation | observation: authMethod = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = "x"': 'accepted 706bab1062ec961b4cdb4cfb',
  'parseExecutorObservation | observation: authMethod = " padded "': 'accepted 7a1680a7aa399392c9b9b6ad',
  'parseExecutorObservation | observation: authMethod = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod removed': 'accepted 954fb315e1c950820fabe502',
  'parseExecutorObservation | observation: authState = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = null': 'accepted 62687336e4feceb6e29ec337',
  'parseExecutorObservation | observation: binaryPath = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = "x"': 'accepted 8a1120e884778bca2bca7b28',
  'parseExecutorObservation | observation: binaryPath = " padded "': 'accepted 39435e8dcceff4aeb6eecfcf',
  'parseExecutorObservation | observation: binaryPath = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = "x"': 'accepted d7233489b7355436b210797c',
  'parseExecutorObservation | observation: machineId = " padded "': 'accepted 3c1b6c5cb0f8fd3ff688a837',
  'parseExecutorObservation | observation: machineId = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = null': 'accepted ce58e6e1cb5c382f1830229b',
  'parseExecutorObservation | observation: version = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = "x"': 'accepted d96b767e1ba1d99582ca3bdc',
  'parseExecutorObservation | observation: version = " padded "': 'accepted eb81b50b02f5970f3d572f4b',
  'parseExecutorObservation | observation: version = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: version removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) + unknown key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: (root) + own __proto__ key': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = "x"': 'accepted 2604701ba4246affa0b5fa11',
  'parseExecutorObservation | legacy: authEvidence = " padded "': 'accepted 06fe01ae7c32a738c36f1483',
  'parseExecutorObservation | legacy: authEvidence = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authEvidence removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: authState removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = "x"': 'accepted b4344fa31d30362d9ba79d27',
  'parseExecutorObservation | legacy: binaryPath = " padded "': 'accepted 322f757957ff5841ce452c5e',
  'parseExecutorObservation | legacy: binaryPath = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: binaryPath removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: harness removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = "x"': 'accepted 497eb89c9b21dc9123bd495f',
  'parseExecutorObservation | legacy: machineId = " padded "': 'accepted 17507e1cc8ab36fb984982f3',
  'parseExecutorObservation | legacy: machineId = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: machineId removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: observedAt removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = "x"': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = " padded "': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: outcome removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = undefined': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = true': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = 0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = -0': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = -1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = 1.5': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = NaN': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = Infinity': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = MAX_SAFE_INTEGER + 1': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = the empty string': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = "x"': 'accepted 574b778633ddd7b15e2e8ac2',
  'parseExecutorObservation | legacy: version = " padded "': 'accepted 31dc1beefdf27dcf2f3bc98c',
  'parseExecutorObservation | legacy: version = an empty array': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version = an empty object': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | legacy: version removed': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = null and authEvidence = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = null and authMethod = null':
    'accepted 7e86ed9ca6bf1c71fc464afa',
  'parseExecutorObservation | observation: accountFingerprint = null and authState = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = null and binaryPath = null':
    'accepted e0680fd449912cb6c7e4bb48',
  'parseExecutorObservation | observation: accountFingerprint = null and harness = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = null and machineId = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = null and observedAt = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = null and outcome = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: accountFingerprint = null and version = null':
    'accepted a93b513d0e30c9f43c59730f',
  'parseExecutorObservation | observation: authEvidence = null and authMethod = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = null and authState = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = null and binaryPath = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = null and harness = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = null and machineId = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = null and observedAt = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = null and outcome = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authEvidence = null and version = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = null and authState = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = null and binaryPath = null':
    'accepted 343ddaa1ca0ab7c0e2686217',
  'parseExecutorObservation | observation: authMethod = null and harness = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = null and machineId = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = null and observedAt = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = null and outcome = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authMethod = null and version = null': 'accepted 415e2110502e3a6a51f1baec',
  'parseExecutorObservation | observation: authState = null and binaryPath = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = null and harness = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = null and machineId = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = null and observedAt = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = null and outcome = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: authState = null and version = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = null and harness = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = null and machineId = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = null and observedAt = null':
    'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = null and outcome = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: binaryPath = null and version = null': 'accepted a9e49e6c37bc50515dd1747f',
  'parseExecutorObservation | observation: harness = null and machineId = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = null and observedAt = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = null and outcome = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: harness = null and version = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = null and observedAt = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = null and outcome = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: machineId = null and version = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = null and outcome = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: observedAt = null and version = null': 'accepted 74234e98afe7498fb5daf1f3',
  'parseExecutorObservation | observation: outcome = null and version = null': 'accepted 74234e98afe7498fb5daf1f3',
};

const PROJECT_GROUP_OUTCOMES: Readonly<Record<string, string>> = {
  'parseProjectGroupConfigs | two groups': 'accepted 4a86718b34c3e3d6a6000526',
  'parseProjectGroupConfigs | no group': 'accepted 4f53cda18c2baa0c0354bb5f',
  'parseProjectGroupConfigs | a selector of gitRemote only': 'accepted 430db79738b623c086ebd6fd',
  'parseProjectGroupConfigs | a selector with an empty gitRemote':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a selector with a blank gitRemote': 'accepted 43c24dff7307f28c40497aa0',
  'parseProjectGroupConfigs | a selector with gitRemote undefined': 'accepted df2685f343e23a9489934c5b',
  'parseProjectGroupConfigs | a selector with gitRemote null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a selector of machineId only': 'accepted 585eaf835b3baa809f078a54',
  'parseProjectGroupConfigs | a selector with an empty machineId':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a selector with a blank machineId': 'accepted e0c62c2f89dfeb8a84bc1d8d',
  'parseProjectGroupConfigs | a selector with machineId undefined': 'accepted ae8439c42d1d87e19d36aa75',
  'parseProjectGroupConfigs | a selector with machineId null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a selector of project only': 'accepted b45f268db005159f35b75c56',
  'parseProjectGroupConfigs | a selector with an empty project': 'accepted 6a823de3317ca866a2eccc08',
  'parseProjectGroupConfigs | a selector with a blank project': 'accepted 4bfde2841be82bad630634a3',
  'parseProjectGroupConfigs | a selector with project undefined': 'accepted 6a823de3317ca866a2eccc08',
  'parseProjectGroupConfigs | a selector with project null': 'accepted 6a823de3317ca866a2eccc08',
  'parseProjectGroupConfigs | a selector of sourcePath only': 'accepted fca9ddbd22e6e0bd9b985b07',
  'parseProjectGroupConfigs | a selector with an empty sourcePath':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a selector with a blank sourcePath': 'accepted 4f6b5dabc34d349b738d8ca8',
  'parseProjectGroupConfigs | a selector with sourcePath undefined': 'accepted 62c821e3860350287e6418d6',
  'parseProjectGroupConfigs | a selector with sourcePath null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a selector with only an unknown key':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a selector with an unknown key beside a known one': 'accepted 8ba44f87d623736759981039',
  'parseProjectGroupConfigs | an empty selector':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a selector as a list':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a group with an unknown key': 'accepted caaa230cc899165b4691ecfa',
  'parseProjectGroupConfigs | a group with an own __proto__ key': 'accepted 2ce580a9bb6269945052f6ef',
  'parseProjectGroupConfigs | a group with empty sources':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a group whose sources are one hole': 'accepted 022a7112939bab3c3545b53a',
  'parseProjectGroupConfigs | a group whose sources hold a hole': 'accepted 87aca954ea8b2811022d3299',
  'parseProjectGroupConfigs | two groups, the first with a holed source list': 'accepted 6cba65ca15f9ab3c268dd4a7',
  'parseProjectGroupConfigs | a hole between two groups':
    "refused TypeError: undefined is not an object (evaluating 'group.id')",
  'parseProjectGroupConfigs | a single hole': "refused TypeError: undefined is not an object (evaluating 'group.id')",
  'parseProjectGroupConfigs | an undefined group':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a blank id and name': 'accepted 42b44159b8dfe4dda2760250',
  'parseProjectGroupConfigs | an empty id':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | duplicate ids': 'refused Error: Invalid project groups: duplicate id "group-a"',
  'parseProjectGroupConfigs | ids differing by case': 'accepted 7847acc9b326716774b5be13',
  'parseProjectGroupConfigs | overlapping selectors':
    'refused Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'parseProjectGroupConfigs | overlapping projects by case':
    'refused Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'parseProjectGroupConfigs | disjoint machines, same project': 'accepted 8c4cf3a9ec774cec4f9caf97',
  'parseProjectGroupConfigs | duplicate ids and overlapping selectors':
    'refused Error: Invalid project groups: duplicate id "group-a"',
  'parseProjectGroupConfigs | a repeated selector inside one group': 'accepted 33de2368321dff36f6352fbc',
  'parseProjectGroupConfigs | a group as a class instance': 'accepted 8d73478532a34cd6530a3ee9',
  'parseProjectGroupConfigs | not a list':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | a string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = "x"':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = " padded "':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) = an empty array': 'accepted 4f53cda18c2baa0c0354bb5f',
  'parseProjectGroupConfigs | groups: (root) = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: (root) with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'group.id')",
  'parseProjectGroupConfigs | groups: (root) with its first element repeated':
    'refused Error: Invalid project groups: duplicate id "group-a"',
  'parseProjectGroupConfigs | groups: 0 = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = "x"':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = " padded "':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0 + unknown key': 'accepted a5ef1e25c57ada5781cc87ef',
  'parseProjectGroupConfigs | groups: 0 + own __proto__ key': 'accepted b648148bb83dc00483df6334',
  'parseProjectGroupConfigs | groups: 0.id = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = "x"': 'accepted 820eb29a1e5c0e91e5d32abc',
  'parseProjectGroupConfigs | groups: 0.id = " padded "': 'accepted 0a25a14a9a04d62043e78bdb',
  'parseProjectGroupConfigs | groups: 0.id = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.id removed':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = "x"': 'accepted 516b2f9cbba9fdf95532e336',
  'parseProjectGroupConfigs | groups: 0.name = " padded "': 'accepted 84b1f1d9d31b2dc4712a3238',
  'parseProjectGroupConfigs | groups: 0.name = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.name removed':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = "x"':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = " padded "':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources removed':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources with a leading hole': 'accepted 6cba65ca15f9ab3c268dd4a7',
  'parseProjectGroupConfigs | groups: 0.sources with its first element repeated': 'accepted 4a5e8c6dc43bb145267607b7',
  'parseProjectGroupConfigs | groups: 0.sources.0 = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = "x"':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = " padded "':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0 + unknown key': 'accepted 0140345242a3785adc133498',
  'parseProjectGroupConfigs | groups: 0.sources.0 + own __proto__ key': 'accepted cc674b147ad0bb107abdd8a4',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = undefined':
    'refused Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = "x"': 'accepted 28a75d4a0dc0f720be3c8fd3',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = " padded "': 'accepted a98758e946478cd9f0c26ec1',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.machineId removed':
    'refused Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = undefined': 'accepted c34eb59d2c4c00230335bc36',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = "x"': 'accepted 1ad3f9bc5c21fb2969654464',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = " padded "': 'accepted 90277bcea0998e018dd65a3c',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.0.project removed': 'accepted b2a62675f8b00a2d4679d37f',
  'parseProjectGroupConfigs | groups: 0.sources.1 = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = "x"':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = " padded "':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1 + unknown key': 'accepted 4afb2f4da6766b8bb563814a',
  'parseProjectGroupConfigs | groups: 0.sources.1 + own __proto__ key': 'accepted 039adb7d7a59e22d71e96e96',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = undefined': 'accepted f54fc396ea9ea27868ed222f',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = "x"': 'accepted e68d410255e2650949d20b02',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = " padded "': 'accepted db379e14f27c297ecf6806aa',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.gitRemote removed': 'accepted f5a40389a36f1397976c1072',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = undefined':
    'refused Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = "x"': 'accepted bb922080284f85ecb7aba459',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = " padded "': 'accepted e1f796f9ee998d44e96cffb3',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 0.sources.1.machineId removed':
    'refused Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'parseProjectGroupConfigs | groups: 1 = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = "x"':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = " padded "':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1 + unknown key': 'accepted 8893a7f6baca171157c6e8cf',
  'parseProjectGroupConfigs | groups: 1 + own __proto__ key': 'accepted b01a0c39ef5f12c94e299f0e',
  'parseProjectGroupConfigs | groups: 1.id = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = "x"': 'accepted 11f5174d5bffe5d67ed4dc6d',
  'parseProjectGroupConfigs | groups: 1.id = " padded "': 'accepted 6a7d25a3dace3aa7d5b45cf4',
  'parseProjectGroupConfigs | groups: 1.id = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.id removed':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = "x"': 'accepted 64ba66b8462bb02e965f5612',
  'parseProjectGroupConfigs | groups: 1.name = " padded "': 'accepted 0d066f92b4c73f9e1bc4da10',
  'parseProjectGroupConfigs | groups: 1.name = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.name removed':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = "x"':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = " padded "':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources removed':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources with a leading hole': 'accepted 0198b772dcca35a32667fd9b',
  'parseProjectGroupConfigs | groups: 1.sources with its first element repeated': 'accepted 4383fc51ae354c9c8f8a97c3',
  'parseProjectGroupConfigs | groups: 1.sources.0 = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = "x"':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = " padded "':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0 + unknown key': 'accepted 5feeabf8e0258cf0caf66d04',
  'parseProjectGroupConfigs | groups: 1.sources.0 + own __proto__ key': 'accepted e0e3dae4de377e5711370966',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = undefined':
    'refused Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = "x"': 'accepted 677e3619070a068ed27b91d0',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = " padded "': 'accepted be9ec6ef5bfe168397f20196',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.machineId removed':
    'refused Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = undefined': 'accepted bd3f5a35eeeddaf1b768850a',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = "x"': 'accepted 96a54e302ad6ca2b8b9102ff',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = " padded "': 'accepted be71cf3dece8177c800f1f40',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.0.sourcePath removed': 'accepted a3bef0088c85b7040851bc0a',
  'parseProjectGroupConfigs | groups: 1.sources.1 = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = undefined':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = "x"':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = " padded "':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1 + unknown key': 'accepted 08d3c65f551e6d817e245648',
  'parseProjectGroupConfigs | groups: 1.sources.1 + own __proto__ key': 'accepted 5e561dbce5ca773a50dd0831',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = undefined':
    'refused Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = "x"': 'accepted ec483c5bdc89dc9290d3fd2f',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = " padded "': 'accepted e0d5f8971ed37e0c2f1157da',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.machineId removed':
    'refused Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = undefined': 'accepted 30f92bec6b8baf2e5717ff11',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = true':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = 0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = -0':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = NaN':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = Infinity':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = the empty string':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = "x"': 'accepted c3174f1c91c3b244461db33f',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = " padded "': 'accepted 078ae7b3a2de8604f3317562',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = an empty array':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'parseProjectGroupConfigs | groups: 1.sources.1.project removed': 'accepted 147f4fe4abe954d813c3f760',
  'isProjectGroupConfigArray | two groups': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | no group': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector of gitRemote only': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with an empty gitRemote': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a selector with a blank gitRemote': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with gitRemote undefined': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with gitRemote null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a selector of machineId only': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with an empty machineId': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a selector with a blank machineId': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with machineId undefined': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with machineId null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a selector of project only': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with an empty project': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with a blank project': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with project undefined': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with project null': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector of sourcePath only': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with an empty sourcePath': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a selector with a blank sourcePath': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with sourcePath undefined': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a selector with sourcePath null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a selector with only an unknown key': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a selector with an unknown key beside a known one': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | an empty selector': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a selector as a list': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a group with an unknown key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a group with an own __proto__ key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a group with empty sources': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a group whose sources are one hole': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a group whose sources hold a hole': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | two groups, the first with a holed source list': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a hole between two groups': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a single hole': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | an undefined group': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a blank id and name': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | an empty id': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | duplicate ids': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | ids differing by case': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | overlapping selectors': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | overlapping projects by case': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | disjoint machines, same project': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | duplicate ids and overlapping selectors': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a repeated selector inside one group': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | a group as a class instance': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | not a list': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | a string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = "x"': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = " padded "': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) = an empty array': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: (root) = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) with a leading hole': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: (root) with its first element repeated': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = "x"': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = " padded "': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0 + unknown key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0 + own __proto__ key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.id = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.id = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.id = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.id removed': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.name = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.name = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.name removed': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = "x"': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = " padded "': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources removed': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources with a leading hole': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources with its first element repeated': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.0 = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = "x"': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = " padded "': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0 + unknown key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.0 + own __proto__ key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = MAX_SAFE_INTEGER + 1':
    'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.machineId removed': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = undefined': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.0.project removed': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.1 = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = "x"': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = " padded "': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1 + unknown key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.1 + own __proto__ key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = undefined': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = MAX_SAFE_INTEGER + 1':
    'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.gitRemote removed': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = MAX_SAFE_INTEGER + 1':
    'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 0.sources.1.machineId removed': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = "x"': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = " padded "': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1 + unknown key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1 + own __proto__ key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.id = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.id = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.id = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.id removed': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.name = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.name = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.name removed': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = "x"': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = " padded "': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources removed': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources with a leading hole': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources with its first element repeated': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.0 = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = "x"': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = " padded "': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0 + unknown key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.0 + own __proto__ key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = MAX_SAFE_INTEGER + 1':
    'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.machineId removed': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = undefined': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = MAX_SAFE_INTEGER + 1':
    'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.0.sourcePath removed': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.1 = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = "x"': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = " padded "': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1 + unknown key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.1 + own __proto__ key': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = undefined': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = MAX_SAFE_INTEGER + 1':
    'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.machineId removed': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = null': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = undefined': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = true': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = 0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = -0': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = -1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = 1.5': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = NaN': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = Infinity': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = MAX_SAFE_INTEGER + 1': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = the empty string': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = "x"': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = " padded "': 'accepted b5bea41b6c623f7c09f1bf24',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = an empty array': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project = an empty object': 'accepted fcbcf165908dd18a9e49f7ff',
  'isProjectGroupConfigArray | groups: 1.sources.1.project removed': 'accepted b5bea41b6c623f7c09f1bf24',
};

describe('stored provider quota, executor observation and project group parsers', () => {
  test('provider quota observations keep their recorded outcomes', () => {
    expect(outcomesOf(quotaObservationCharacterizationCases())).toEqual(QUOTA_OBSERVATION_OUTCOMES);
  });

  test('provider quota history requests and results keep their recorded outcomes', () => {
    expect(outcomesOf(quotaHistoryCharacterizationCases())).toEqual(QUOTA_HISTORY_OUTCOMES);
  });

  test('executor observations keep their recorded outcomes', () => {
    expect(outcomesOf(executorObservationCharacterizationCases())).toEqual(EXECUTOR_OBSERVATION_OUTCOMES);
  });

  test('project group configs keep their recorded outcomes', () => {
    expect(outcomesOf(projectGroupCharacterizationCases())).toEqual(PROJECT_GROUP_OUTCOMES);
  });
});
