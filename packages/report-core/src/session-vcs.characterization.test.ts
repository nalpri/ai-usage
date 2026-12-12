/**
 * Characterization of the session source-control parsers, recorded on 0833f005, before their conversion to Effect Schema
 * (plan 148, packet C2). Each case (inputs in `session-vcs.characterization.test-fixture.ts`) is accepted with a digest of its exact
 * output (key order, `undefined` keys, holes and `-0` included) or refused with its thrown class and exact
 * message. The table must pass unchanged on the converted parsers: a changed line is a changed answer.
 */
import { describe, expect, test } from 'bun:test';
import { outcomesOf } from './parser-characterization.test-fixture';
import {
  sessionVcsCharacterizationCases,
  sessionVcsContextPredicateCases,
} from './session-vcs.characterization.test-fixture';

// recorded on 0833f005, 2026-12-07
const SESSION_SOURCE_CONTROL_OUTCOMES: Readonly<Record<string, string>> = {
  'parseSessionVcsContext | the valid GitHub context': 'accepted 16d5d4757b0dc7142dac1a33',
  'parseSessionVcsContext | the valid GitLab context': 'accepted cdaf19cfbe7bf2d552ba9360',
  'parseSessionVcsContext | the valid generic-forge context': 'accepted 92caa00892e23d3660b283b9',
  'parseSessionVcsContext | the empty context': 'accepted 9c99f0e7d42dd9e48a8a3b4c',
  'parseSessionVcsContext | a partial context omitting a branch URL': 'accepted ffc9a9d9f688195751f5729a',
  'parseSessionVcsContext | a complete context omitting a branch URL':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | a branch URL of another repository':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | a branch URL with a trailing query delimiter': 'accepted 16d5d4757b0dc7142dac1a33',
  'parseSessionVcsContext | a commit URL of another repository':
    'refused Error: Session VCS commit URL does not match its repository',
  'parseSessionVcsContext | a commit URL with an upper-case hash':
    'refused Error: Session VCS commit URL does not match its repository',
  'parseSessionVcsContext | a commit URL without a forge':
    'refused Error: Session VCS commit URL does not match its repository',
  'parseSessionVcsContext | a repository URL of another forge':
    'refused Error: Session VCS repository URL does not match its forge',
  'parseSessionVcsContext | a repository without its forge URL':
    'refused Error: Session VCS repository URL does not match its forge',
  'parseSessionVcsContext | a repository host with a slash': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | a repository host with an underscore': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | a repository upper-case host': 'accepted f7f11ad13cf6788dca1eaf61',
  'parseSessionVcsContext | branches out of order':
    'refused Error: Session VCS branches must be chronologically ordered',
  'parseSessionVcsContext | branches with an unknown first observation': 'accepted f92799948d8ba24408bb1e17',
  'parseSessionVcsContext | a branch ending before it starts': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | a branch with a non-canonical timestamp': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | pull requests out of order':
    'refused Error: Session VCS pull requests must be chronologically ordered',
  'parseSessionVcsContext | pull requests with a duplicate URL':
    'refused Error: Session VCS pull requests must be unique',
  'parseSessionVcsContext | pull requests with equal times ordered by URL': 'accepted f21fa4c91512025d6a9eaed9',
  'parseSessionVcsContext | a pull request with provenance undefined': 'accepted 4d5a4495f831f5412a71fcca',
  'parseSessionVcsContext | a pull request with another provenance':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a pull request number 0': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a pull request number null': 'accepted 9d1a7acd95cc2c1009dab6c2',
  'parseSessionVcsContext | a pull request URL keeping a query delimiter': 'accepted ee40820ca2c1c0af730a0ec3',
  'parseSessionVcsContext | a commit hash of 64 characters': 'accepted 41857f834c564ea0f6a9eb96',
  'parseSessionVcsContext | a commit hash of 65 characters': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | a commit hash with a non-hex character': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | an owner path of one segment': 'accepted 4be9a7c2382fa6b0188f0394',
  'parseSessionVcsContext | a branch name at the text bound': 'accepted d2eb4a40e2c83d428f16a836',
  'parseSessionVcsContext | a branch name one over the text bound': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | a branch name of astral characters at the UTF-16 bound':
    'accepted 37382a7d9bab2fa55cc6ade6',
  'parseSessionVcsContext | a branch name of astral characters one unit over':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | a branch name with a control character': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | a branch name with DEL': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | a branch name with a tab': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | a branch name with a lone surrogate': 'accepted 03ae4d981c721224cbe2d461',
  'parseSessionVcsContext | an owner path at the text bound': 'accepted de795c9ad5cc49c859f73ff2',
  'parseSessionVcsContext | an owner path one over the text bound': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | an owner path of astral characters at the UTF-16 bound':
    'accepted aca01852063cbacdb954f862',
  'parseSessionVcsContext | an owner path of astral characters one unit over':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | an owner path with a control character': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | an owner path with DEL': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | an owner path with a tab': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | an owner path with a lone surrogate': 'accepted 2402b89a866f764f508e0d55',
  'parseSessionVcsContext | a pull request repository at the text bound': 'accepted 404bfeee984e9736041922db',
  'parseSessionVcsContext | a pull request repository one over the text bound':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a pull request repository of astral characters at the UTF-16 bound':
    'accepted 6db1724285332787751e6fe9',
  'parseSessionVcsContext | a pull request repository of astral characters one unit over':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a pull request repository with a control character':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a pull request repository with DEL': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a pull request repository with a tab': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a pull request repository with a lone surrogate': 'accepted 076049ce1184006f567fb0f6',
  'parseSessionVcsContext | a pull request URL over the URL bound':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a pull request URL over http': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a pull request URL with credentials': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a pull request URL with a query': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a pull request URL with an empty query': 'accepted 0c27023452085b054c21681d',
  'parseSessionVcsContext | a pull request URL with an empty fragment': 'accepted efde6b27e138c5a2a85de92e',
  'parseSessionVcsContext | a pull request URL upper-case host': 'accepted e1430b67a1c6def2697f82fc',
  'parseSessionVcsContext | a pull request URL not a URL': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a repository URL over the URL bound': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | a repository URL over http': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | a repository URL with credentials': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | a repository URL with a query': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | a repository URL with an empty query': 'accepted 16d5d4757b0dc7142dac1a33',
  'parseSessionVcsContext | a repository URL with an empty fragment': 'accepted 16d5d4757b0dc7142dac1a33',
  'parseSessionVcsContext | a repository URL upper-case host': 'accepted 16d5d4757b0dc7142dac1a33',
  'parseSessionVcsContext | a repository URL not a URL': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | several faults: unknown key and bad branch':
    'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | several faults: bad branch and bad commit': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | several faults: bad repository and bad branch URL':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | several faults: bad pull request and duplicate':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | a class instance': 'accepted 9c99f0e7d42dd9e48a8a3b4c',
  'parseSessionVcsContext | a Date': 'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | an array': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | a string': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | undefined': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | context at the byte budget (exact: false)': 'accepted 29c030b3a2a1ed97c7394698',
  'parseSessionVcsContext | context one byte over the budget (exact: false)': 'accepted 29c030b3a2a1ed97c7394698',
  // recorded on 0df382d8 (the parsers of 0833f005), 2026-12-07, after review round 1
  'parseSessionVcsContext | context of exactly the byte budget': 'accepted da536181bbc6d5e4ed9f89e3',
  'parseSessionVcsContext | context of exactly one byte over the budget':
    'refused Error: Session VCS context exceeds its byte budget',
  'parseSessionVcsContext | branches at the item budget': 'accepted b8e6725bf2fdc2e7c2e2dada',
  'parseSessionVcsContext | branches over the item budget':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | pull requests over the item budget':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: (root) = null': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = undefined': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = true': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = 0': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = -0': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = -1': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = 1.5': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = NaN': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = Infinity': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = the empty string': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = "x"': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = " padded "': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = an empty array': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) = an empty object':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: (root) + unknown key': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: (root) + own __proto__ key':
    'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | GitHub context: branches = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = undefined':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = true':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = 0': 'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = -0':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = -1':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = 1.5':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = NaN':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = Infinity':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = the empty string':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = "x"':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = " padded "':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = an empty array': 'accepted 7567960ff45d877d50eb921a',
  'parseSessionVcsContext | GitHub context: branches = an empty object':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches removed':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'branch.name')",
  'parseSessionVcsContext | GitHub context: branches with its first element repeated':
    'refused Error: Session VCS branches must be chronologically ordered',
  'parseSessionVcsContext | GitHub context: branches.0 = null': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = undefined': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = true': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = 0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = -0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = -1': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = 1.5': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = NaN': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = Infinity': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = "x"': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = " padded "': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 + unknown key': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 + own __proto__ key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null': 'accepted 808baa7a3da1f5eb6870019e',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = undefined':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = true':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = 0':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = -0':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = -1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = 1.5':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = NaN':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = Infinity':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = "x"':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = " padded "':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt removed':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null': 'accepted 651e83f04cf4e52f0b9822de',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = undefined':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = true':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = 0':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = -0':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = -1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = 1.5':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = NaN':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = Infinity':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = "x"':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = " padded "':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt removed':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = undefined':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = true': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = 0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = -0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = -1': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = 1.5': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = NaN': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = Infinity': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = "x"':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.0.name = " padded "':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.0.name = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name removed': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = undefined':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = true':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = 0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = -0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = -1': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = 1.5':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = NaN':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = Infinity':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = "x"':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = " padded "':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance removed':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = undefined':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = true': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = 0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = -0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = -1': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = 1.5': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = NaN': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = Infinity':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = "x"': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = " padded "':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.webUrl removed': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = null': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = undefined': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = true': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = 0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = -0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = -1': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = 1.5': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = NaN': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = Infinity': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = "x"': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = " padded "': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 + unknown key': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1 + own __proto__ key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = null': 'accepted f92799948d8ba24408bb1e17',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = undefined':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = true':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = 0':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = -0':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = -1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = 1.5':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = NaN':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = Infinity':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = "x"':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = " padded "':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.firstObservedAt removed':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = undefined':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = true':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = 0':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = -0':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = -1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = 1.5':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = NaN':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = Infinity':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = "x"':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = " padded "':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.lastObservedAt removed':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = null': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = undefined':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = true': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = 0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = -0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = -1': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = 1.5': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = NaN': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = Infinity': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = "x"':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.1.name = " padded "':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.1.name = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.name removed': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = undefined':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = true':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = 0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = -0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = -1': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = 1.5':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = NaN':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = Infinity':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = "x"':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = " padded "':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.provenance removed':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = undefined':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = true': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = 0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = -0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = -1': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = 1.5': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = NaN': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = Infinity':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = "x"': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = " padded "':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.1.webUrl removed': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = null': 'accepted 58737547bc0844564d387b51',
  'parseSessionVcsContext | GitHub context: headCommit = undefined': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = true': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = 0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = -0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = -1': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = 1.5': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = NaN': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = Infinity': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = the empty string':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = "x"': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = " padded "': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = an empty array':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit = an empty object':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit removed': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit + unknown key': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit + own __proto__ key':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = null': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = undefined':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = true': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = 0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = -0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = -1': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = 1.5': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = NaN': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = Infinity': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = the empty string':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = "x"': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = " padded "':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = an empty array':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash = an empty object':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.hash removed': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = null': 'accepted 36afaddff9725e00f5da8373',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = undefined':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = true':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = 0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = -0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = -1': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = 1.5':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = NaN':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = Infinity':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = the empty string':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = "x"':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = " padded "':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = an empty array':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt = an empty object':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.observedAt removed':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = null':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = undefined':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = true':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = 0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = -0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = -1': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = 1.5':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = NaN':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = Infinity':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = the empty string':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = "x"':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = " padded "':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = an empty array':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance = an empty object':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.provenance removed':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = null':
    'refused Error: Session VCS commit URL does not match its repository',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = undefined':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = true': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = 0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = -0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = -1': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = 1.5': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = NaN': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = Infinity':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = the empty string':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = "x"': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = " padded "':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = an empty array':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl = an empty object':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: headCommit.webUrl removed': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = undefined':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = true': 'accepted 306b17bf1a9fadaabb287bcd',
  'parseSessionVcsContext | GitHub context: partial = 0': 'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = -0': 'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = -1': 'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = 1.5':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = NaN':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = Infinity':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = the empty string':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = "x"':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = " padded "':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = an empty array':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial = an empty object':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: partial removed':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = undefined':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = true':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = 0':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = -0':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = -1':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = 1.5':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = NaN':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = Infinity':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = the empty string':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = "x"':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = " padded "':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests = an empty array': 'accepted 4052879b8ad65a8a67892e5e',
  'parseSessionVcsContext | GitHub context: pullRequests = an empty object':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests removed':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: pullRequests with a leading hole':
    'refused Error: Session VCS pull requests must be chronologically ordered',
  'parseSessionVcsContext | GitHub context: pullRequests with its first element repeated':
    'refused Error: Session VCS pull requests must be unique',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = 0': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = -0': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = -1': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = 1.5': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = NaN': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = "x"': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 + unknown key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0 + own __proto__ key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = null': 'accepted 9d1a7acd95cc2c1009dab6c2',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.number removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.observedAt removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = null': 'accepted 9dbd2449c6db3245cd8673e8',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = "x"': 'accepted 7f907eb71e0dc1390bcabc83',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = " padded "':
    'accepted 38d46a23cc0b47e565e0ad77',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.repository removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.0.url removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = 0': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = -0': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = -1': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = 1.5': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = NaN': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = "x"': 'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 + unknown key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1 + own __proto__ key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = null': 'accepted 0e22e6ce61227be34265a06f',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.number removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = null':
    'refused Error: Session VCS pull requests must be chronologically ordered',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.observedAt removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = undefined': 'accepted b173923d93fe240f1bcc62a6',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.provenance removed': 'accepted 22d39637c7c2a27d2899ac6e',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = null': 'accepted 80454263e109dc92be4db188',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = "x"': 'accepted 1ee987ef3abfe3b2f7d5afa3',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = " padded "':
    'accepted 757b433055e061edf405b8c1',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.repository removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: pullRequests.1.url removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: repository = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: repository = undefined': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = true': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = 0': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = -0': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = -1': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = 1.5': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = NaN': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = Infinity': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = the empty string':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = "x"': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = " padded "':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = an empty array':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository = an empty object':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository removed': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository + unknown key':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository + own __proto__ key':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = null': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = undefined':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = true': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = 0': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = -0': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = -1': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = 1.5': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = NaN': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = Infinity':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = the empty string':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = "x"':
    'refused Error: Session VCS repository URL does not match its forge',
  'parseSessionVcsContext | GitHub context: repository.host = " padded "':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = an empty array':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host = an empty object':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.host removed':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = null':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = undefined':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = true':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = 0':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = -0':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = -1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = 1.5':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = NaN':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = Infinity':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = the empty string':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = "x"':
    'refused Error: Session VCS repository URL does not match its forge',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = " padded "':
    'refused Error: Session VCS repository URL does not match its forge',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = an empty array':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath = an empty object':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.ownerPath removed':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = null':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = undefined':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = true':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = 0':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = -0':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = -1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = 1.5':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = NaN':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = Infinity':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = the empty string':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = "x"':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = " padded "':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = an empty array':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance = an empty object':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.provenance removed':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = null':
    'refused Error: Session VCS repository URL does not match its forge',
  'parseSessionVcsContext | GitHub context: repository.webUrl = undefined':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = true':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = 0': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = -0': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = -1': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = 1.5':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = NaN':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = Infinity':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = the empty string':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = "x"':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = " padded "':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = an empty array':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl = an empty object':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: repository.webUrl removed':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: (root) = null': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = undefined': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = true': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = 0': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = -0': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = -1': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = 1.5': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = NaN': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = Infinity': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = the empty string':
    'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = "x"': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = " padded "': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = an empty array': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) = an empty object':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: (root) + unknown key': 'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: (root) + own __proto__ key':
    'refused Error: Session VCS context is invalid',
  'parseSessionVcsContext | generic context: branches = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = undefined':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = true':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = 0':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = -0':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = -1':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = 1.5':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = NaN':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = Infinity':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = the empty string':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = "x"':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = " padded "':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches = an empty array': 'accepted 1a4291266e36c6a1b9d0aef6',
  'parseSessionVcsContext | generic context: branches = an empty object':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches removed':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: branches with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'branch.name')",
  'parseSessionVcsContext | generic context: branches with its first element repeated':
    'accepted 5b45108ed42cf37b8e41c181',
  'parseSessionVcsContext | generic context: branches.0 = null': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = undefined': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = true': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = 0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = -0': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = -1': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = 1.5': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = NaN': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = Infinity': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = the empty string':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = "x"': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = " padded "': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = an empty array':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 = an empty object':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 + unknown key': 'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: branches.0 + own __proto__ key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | generic context: headCommit = null': 'accepted faee6ed10bee48500c73589b',
  'parseSessionVcsContext | generic context: headCommit = undefined': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = true': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = 0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = -0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = -1': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = 1.5': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = NaN': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = Infinity': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = the empty string':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = "x"': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = " padded "': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = an empty array':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit = an empty object':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit removed': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit + unknown key': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit + own __proto__ key':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = null': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = undefined':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = true': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = 0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = -0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = -1': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = 1.5': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = NaN': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = Infinity':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = the empty string':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = "x"': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = " padded "':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = an empty array':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash = an empty object':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.hash removed': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = undefined':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = true':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = 0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = -0':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = -1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = 1.5':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = NaN':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = Infinity':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = the empty string':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = "x"':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = " padded "':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = an empty array':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt = an empty object':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.observedAt removed':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = null':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = undefined':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = true':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = 0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = -0':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = -1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = 1.5':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = NaN':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = Infinity':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = the empty string':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = "x"':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = " padded "':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = an empty array':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance = an empty object':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.provenance removed':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = undefined':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = true': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = 0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = -0': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = -1': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = 1.5': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = NaN': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = Infinity':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = the empty string':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = "x"': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = " padded "':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = an empty array':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl = an empty object':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: headCommit.webUrl removed': 'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | generic context: partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = undefined':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = true': 'accepted dcb72ab2fefe42f64fea79c7',
  'parseSessionVcsContext | generic context: partial = 0': 'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = -0':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = -1':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = 1.5':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = NaN':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = Infinity':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = the empty string':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = "x"':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = " padded "':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = an empty array':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial = an empty object':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: partial removed':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = undefined':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = true':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = 0':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = -0':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = -1':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = 1.5':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = NaN':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = Infinity':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = the empty string':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = "x"':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = " padded "':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests = an empty object':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests removed':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | generic context: pullRequests with a leading hole': 'accepted a8f7c5be0acbf63a3c154abc',
  'parseSessionVcsContext | generic context: repository = null': 'accepted e1801f852482d9fb587eab34',
  'parseSessionVcsContext | generic context: repository = undefined':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = true': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = 0': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = -0': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = -1': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = 1.5': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = NaN': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = Infinity': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = the empty string':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = "x"': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = " padded "':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = an empty array':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository = an empty object':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository removed': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository + unknown key':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository + own __proto__ key':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = null':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = undefined':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = true':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = 0': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = -0': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = -1': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = 1.5': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = NaN': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = Infinity':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = the empty string':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = "x"': 'accepted 7c0f6095fd17f60a121db0f6',
  'parseSessionVcsContext | generic context: repository.host = " padded "':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = an empty array':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host = an empty object':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.host removed':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = null':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = undefined':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = true':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = 0':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = -0':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = -1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = 1.5':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = NaN':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = Infinity':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = the empty string':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = "x"': 'accepted cece098d69be08c5447be64f',
  'parseSessionVcsContext | generic context: repository.ownerPath = " padded "': 'accepted a8ea3f4e48a1df01740524a3',
  'parseSessionVcsContext | generic context: repository.ownerPath = an empty array':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath = an empty object':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.ownerPath removed':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = null':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = undefined':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = true':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = 0':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = -0':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = -1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = 1.5':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = NaN':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = Infinity':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = the empty string':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = "x"':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = " padded "':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = an empty array':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance = an empty object':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.provenance removed':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = undefined':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = true':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = 0': 'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = -0':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = -1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = 1.5':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = NaN':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = Infinity':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = the empty string':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = "x"':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = " padded "':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = an empty array':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl = an empty object':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | generic context: repository.webUrl removed':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: branches = null and headCommit = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and headCommit + unknown key':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and headCommit.hash = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and headCommit.observedAt = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and headCommit.provenance = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and headCommit.webUrl = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.0 = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.0 + unknown key':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.0.number = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.0.observedAt = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.0.repository = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.0.url = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.1 = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.1 + unknown key':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.1.number = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.1.observedAt = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.1.provenance = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.1.repository = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and pullRequests.1.url = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and repository = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and repository + unknown key':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and repository.host = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and repository.ownerPath = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and repository.provenance = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches = null and repository.webUrl = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches.0 = null and branches.1 = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and branches.1 + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and branches.1.firstObservedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and branches.1.lastObservedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and branches.1.name = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and branches.1.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and branches.1.webUrl = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and headCommit = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and headCommit + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and headCommit.hash = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and headCommit.observedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and headCommit.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and headCommit.webUrl = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.0 = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.0 + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.0.number = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.0.observedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.0.repository = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.0.url = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.1 = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.1 + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.1.number = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.1.observedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.1.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.1.repository = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and pullRequests.1.url = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and repository = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and repository + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and repository.host = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and repository.ownerPath = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and repository.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0 = null and repository.webUrl = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and branches.0.lastObservedAt = null':
    'accepted a2d3f2b6c845851fd251de93',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and branches.0.name = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and branches.0.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and branches.0.webUrl = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and branches.1 = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and branches.1 + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and branches.1.firstObservedAt = null':
    'accepted a7e69294ca7f119d1651f0c0',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and branches.1.lastObservedAt = null':
    'accepted 808baa7a3da1f5eb6870019e',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and branches.1.name = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and branches.1.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and branches.1.webUrl = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and headCommit = null':
    'accepted a1fb116f1c32b6331119e3c8',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and headCommit + unknown key':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and headCommit.hash = null':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and headCommit.observedAt = null':
    'accepted 07c3bb7676acb3649f8cb0e1',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and headCommit.provenance = null':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and headCommit.webUrl = null':
    'refused Error: Session VCS commit URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.0 = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.0 + unknown key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.0.number = null':
    'accepted db47a0f80a6fdd7569e70afa',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.0.observedAt = null':
    'accepted 808baa7a3da1f5eb6870019e',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.0.repository = null':
    'accepted 22477d0c2f16013f9323ad1f',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.0.url = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.1 = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.1 + unknown key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.1.number = null':
    'accepted 4dc980b2acbbadb4d5c0a324',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.1.observedAt = null':
    'refused Error: Session VCS pull requests must be chronologically ordered',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.1.provenance = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.1.repository = null':
    'accepted 26af779b148e08388733f029',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and pullRequests.1.url = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and repository = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and repository + unknown key':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and repository.host = null':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and repository.ownerPath = null':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and repository.provenance = null':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.firstObservedAt = null and repository.webUrl = null':
    'refused Error: Session VCS repository URL does not match its forge',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and branches.0.name = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and branches.0.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and branches.0.webUrl = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and branches.1 = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and branches.1 + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and branches.1.firstObservedAt = null':
    'accepted fe0e677778400c17430dd80f',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and branches.1.lastObservedAt = null':
    'accepted 651e83f04cf4e52f0b9822de',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and branches.1.name = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and branches.1.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and branches.1.webUrl = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and headCommit = null':
    'accepted 84442a669e796bb74b4b3347',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and headCommit + unknown key':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and headCommit.hash = null':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and headCommit.observedAt = null':
    'accepted 1283500db8a0ffd7dfd9a0b2',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and headCommit.provenance = null':
    'refused Error: Session VCS commit is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and headCommit.webUrl = null':
    'refused Error: Session VCS commit URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.0 = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.0 + unknown key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.0.number = null':
    'accepted 235eda94c5e7f725903737a9',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.0.observedAt = null':
    'accepted 651e83f04cf4e52f0b9822de',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.0.repository = null':
    'accepted 7382cc1e8b9f14c48d1efeb5',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.0.url = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.1 = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.1 + unknown key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.1.number = null':
    'accepted 24f2c5d85e9b7841c2f236a4',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.1.observedAt = null':
    'refused Error: Session VCS pull requests must be chronologically ordered',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.1.provenance = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.1.repository = null':
    'accepted 942fe7d900fc1bb4e664e175',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and pullRequests.1.url = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and repository = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and repository + unknown key':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and repository.host = null':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and repository.ownerPath = null':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and repository.provenance = null':
    'refused Error: Session VCS repository is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.lastObservedAt = null and repository.webUrl = null':
    'refused Error: Session VCS repository URL does not match its forge',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and branches.0.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and branches.0.webUrl = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and branches.1 = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and branches.1 + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and branches.1.firstObservedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and branches.1.lastObservedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and branches.1.name = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and branches.1.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and branches.1.webUrl = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and headCommit = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and headCommit + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and headCommit.hash = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and headCommit.observedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and headCommit.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and headCommit.webUrl = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.0 = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.0 + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.0.number = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.0.observedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.0.repository = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.0.url = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.1 = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.1 + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.1.number = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.1.observedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.1.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.1.repository = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and pullRequests.1.url = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and repository = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and repository + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and repository.host = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and repository.ownerPath = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and repository.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.name = null and repository.webUrl = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and branches.0.webUrl = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and branches.1 = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and branches.1 + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and branches.1.firstObservedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and branches.1.lastObservedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and branches.1.name = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and branches.1.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and branches.1.webUrl = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and headCommit = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and headCommit + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and headCommit.hash = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and headCommit.observedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and headCommit.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and headCommit.webUrl = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.0 = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.0 + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.0.number = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.0.observedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.0.repository = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.0.url = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.1 = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.1 + unknown key':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.1.number = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.1.observedAt = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.1.provenance = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsContext | GitHub context: branches.0.provenance = null and pullRequests.1.repository = null':
    'refused Error: Session VCS branch is invalid',
  'parseSessionVcsResolveRequest | valid': 'accepted 7b493dbd9bc85dab7ecea335',
  'parseSessionVcsResolveRequest | revision at its bound': 'accepted 6e5d0fbe734ab4f2ab432192',
  'parseSessionVcsResolveRequest | revision over its bound':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | rowId at its bound': 'accepted 1b41996d17490221166141ec',
  'parseSessionVcsResolveRequest | rowId over its bound':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | rowId of astral characters at the UTF-16 bound': 'accepted 4b4944bf1cc2fcae36843eaf',
  'parseSessionVcsResolveRequest | rowId padded': 'accepted e2462bfc2618deccfb3b4cc4',
  'parseSessionVcsResolveRequest | a bad revision and a bad rowId':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: (root) = null': 'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = undefined':
    'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = true': 'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = 0': 'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = -0': 'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = -1': 'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = 1.5': 'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = NaN': 'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = Infinity': 'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = the empty string':
    'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = "x"': 'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = " padded "':
    'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = an empty array':
    'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) = an empty object':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: (root) + unknown key':
    'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: (root) + own __proto__ key':
    'refused Error: Session VCS resolve request is invalid',
  'parseSessionVcsResolveRequest | request: revision = null':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = undefined':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = true':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = 0':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = -0':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = -1':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = 1.5':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = NaN':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = Infinity':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = the empty string':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = "x"': 'accepted 49a5d576b6502552bb5c8568',
  'parseSessionVcsResolveRequest | request: revision = " padded "':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = an empty array':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision = an empty object':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: revision removed':
    'refused Error: Session VCS revision must be a canonical opaque identifier',
  'parseSessionVcsResolveRequest | request: rowId = null':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = undefined':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = true':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = 0':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = -0':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = -1':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = 1.5':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = NaN':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = Infinity':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = the empty string':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = "x"': 'accepted 81035f7d04b079a5317bc8f3',
  'parseSessionVcsResolveRequest | request: rowId = " padded "': 'accepted 5381823a8f89c95cfc93db33',
  'parseSessionVcsResolveRequest | request: rowId = an empty array':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId = an empty object':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: rowId removed':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveRequest | request: revision = null and rowId = null':
    'refused Error: Session VCS resolve request identity is invalid',
  'parseSessionVcsResolveResponse | available': 'accepted 205a142475d56a15ea04c7d9',
  'parseSessionVcsResolveResponse | available with no pull request': 'accepted 6dcae7850d60fcc2c16c72e8',
  'parseSessionVcsResolveResponse | available with a URL to normalize': 'accepted e0c624cf4258fc5708d6075e',
  'parseSessionVcsResolveResponse | unavailable: not-local': 'accepted b7484622029edcee5f3e2b54',
  'parseSessionVcsResolveResponse | unavailable: provenance-unavailable': 'accepted be8e6509792f99bdb2479906',
  'parseSessionVcsResolveResponse | unavailable: resolver-unavailable': 'accepted 6bbffd99ac7973a678a636a6',
  'parseSessionVcsResolveResponse | unavailable: repository-unsupported': 'accepted e1cbf0e490ce162af30ae245',
  'parseSessionVcsResolveResponse | unavailable: not-found': 'accepted f0c0c983bc5f505d26bb1601',
  'parseSessionVcsResolveResponse | unavailable: timed-out': 'accepted a8356222b3ad6d7bd77e35f5',
  'parseSessionVcsResolveResponse | unavailable with an unknown reason':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | an unknown status': 'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available with too many pull requests':
    'refused Error: Session VCS context exceeds its item budget',
  // recorded on 0df382d8 (the parsers of 0833f005), 2026-12-07, after review round 1
  'parseSessionVcsResolveResponse | available with pull requests of exactly the byte budget':
    'accepted c99d2111efed2ef4e3b4c3cc',
  'parseSessionVcsResolveResponse | available with pull requests of exactly one byte over the budget':
    'refused Error: Session VCS context exceeds its byte budget',
  'parseSessionVcsResolveResponse | available with unordered pull requests':
    'refused Error: Session VCS pull requests must be chronologically ordered',
  'parseSessionVcsResolveResponse | available: (root) = null': 'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = undefined':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = true': 'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = 0': 'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = -0': 'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = -1': 'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = 1.5': 'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = NaN': 'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = Infinity':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = the empty string':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = "x"': 'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = " padded "':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = an empty array':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | available: (root) = an empty object':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: (root) + unknown key':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: (root) + own __proto__ key':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = null':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = undefined':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = true':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = 0':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = -0':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = -1':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = 1.5':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = NaN':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = Infinity':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = the empty string':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = "x"':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = " padded "':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = an empty array': 'accepted 6dcae7850d60fcc2c16c72e8',
  'parseSessionVcsResolveResponse | available: pullRequests = an empty object':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests removed':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests with a leading hole':
    'refused Error: Session VCS pull requests must be chronologically ordered',
  'parseSessionVcsResolveResponse | available: pullRequests with its first element repeated':
    'refused Error: Session VCS pull requests must be unique',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 + unknown key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 + own __proto__ key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = null': 'accepted 7d423da817e3ef52c6ebc2b1',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.number removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.observedAt removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = null': 'accepted e65dd093b1819afcdd01412f',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = "x"': 'accepted b59b46ae8ab20f53646e6360',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = " padded "':
    'accepted 1ce254868bc699d84de3bdeb',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.repository removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0.url removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 + unknown key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 + own __proto__ key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = null': 'accepted e32a593085c446ad193d0b14',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.number removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = null': 'accepted 8b9279ff36580cb3a89da129',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.observedAt removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = undefined':
    'accepted 0c1a250d1df6d665a2dc3235',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.provenance removed': 'accepted b552b8d2a0fe64ef807c37a9',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = null': 'accepted 9bec7c7d9b51d8b5ddc8531d',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = "x"': 'accepted da33e59a3662a94ea4ebfa80',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = " padded "':
    'accepted 3ff456f176ae2ac568a2272b',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.repository removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = undefined':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = true':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = 0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = -0':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = -1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = 1.5':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = NaN':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = Infinity':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = the empty string':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = "x"':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = " padded "':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = an empty array':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url = an empty object':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1.url removed':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = null':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = undefined':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = true':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = 0':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = -0':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = -1':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = 1.5':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = NaN':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = Infinity':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = the empty string':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = "x"':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = " padded "':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = an empty array':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = an empty object':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl removed':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = null':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = undefined':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = true':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = 0': 'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = -0': 'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = -1': 'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = 1.5':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = NaN':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = Infinity':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = the empty string':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = "x"':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = " padded "':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = an empty array':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status = an empty object':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: status removed':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = null':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = undefined':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = true':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = 0': 'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = -0': 'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = -1': 'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = 1.5':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = NaN':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = Infinity':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = the empty string':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = "x"':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = " padded "':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = an empty array':
    'refused Error: Session VCS resolve response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) = an empty object':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) + unknown key':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: (root) + own __proto__ key':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = null':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = undefined':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = true':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = 0':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = -0':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = -1':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = 1.5':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = NaN':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = Infinity':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = the empty string':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = "x"':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = " padded "':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = an empty array':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason = an empty object':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: reason removed':
    'refused Error: Session VCS unavailable response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = null':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = undefined':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = true':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = 0':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = -0':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = -1':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = 1.5':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = NaN':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = Infinity':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = the empty string':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = "x"':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = " padded "':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = an empty array':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status = an empty object':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | unavailable: status removed':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = null and repositoryUrl = null':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests = null and status = null':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = null and pullRequests.1 = null':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = null and pullRequests.1 + unknown key':
    'refused Error: Session VCS pull request is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = null and repositoryUrl = null':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.0 = null and status = null':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = null and repositoryUrl = null':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: pullRequests.1 = null and status = null':
    'refused Error: Session VCS available response is invalid',
  'parseSessionVcsResolveResponse | available: repositoryUrl = null and status = null':
    'refused Error: Session VCS available response is invalid',
};

describe('session source-control parsers (characterization recorded on 0833f005)', () => {
  test('every case keeps its recorded outcome, class and message', () => {
    expect(outcomesOf(sessionVcsCharacterizationCases())).toStrictEqual(SESSION_SOURCE_CONTROL_OUTCOMES);
  });

  test('isSessionVcsContext answers true exactly where parseSessionVcsContext accepts', () => {
    const { no = '', yes = '' } = outcomesOf([
      ['no', () => false],
      ['yes', () => true],
    ]);
    for (const [name, answer] of Object.entries(outcomesOf(sessionVcsContextPredicateCases()))) {
      const parserOutcome =
        SESSION_SOURCE_CONTROL_OUTCOMES[name.replace('isSessionVcsContext | ', 'parseSessionVcsContext | ')];
      expect([name, answer]).toStrictEqual([name, parserOutcome?.startsWith('accepted ') ? yes : no]);
    }
  });
});
