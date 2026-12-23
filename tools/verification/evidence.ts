import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { canonicalJson, type JsonValue } from './digest';
import { VerificationRefusal } from './refusal';

const MAX_EVIDENCE_BYTES = 64 * 1024;
const PERSONAL_PATH = /(?<![\w.-])(?:\/home\/|\/Users\/|\/root\/|[A-Z]:\\Users\\)[^/\\"\s]+/;
const CREDENTIAL =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[opsu]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+)|Bearer\s+[\w.~+/-]{16,}/;
const REGEXP_SYNTAX = /[.*+?^${}()|[\]\\]/g;
/** A login or machine name this short, or this common, cannot be told apart from ordinary words and sandbox paths. */
const MIN_NAME_LENGTH = 4;
const COMMON_NAMES = new Set(['home', 'localhost', 'product', 'root', 'runner', 'tools', 'user', 'work']);

const wholeWord = (name: string): RegExp =>
  new RegExp(`(?<![A-Za-z0-9])${name.replace(REGEXP_SYNTAX, String.raw`\$&`)}(?![A-Za-z0-9])`, 'i');

/** At the start of a path only: a sandbox has a `/work/tmp` of its own. */
const isBelowDirectory = (directory: string): RegExp =>
  new RegExp(`(?<![\\w.-])${directory.replace(REGEXP_SYNTAX, String.raw`\$&`)}/`);

const isDistinctive = (name: string): boolean =>
  name.length >= MIN_NAME_LENGTH && !COMMON_NAMES.has(name.toLowerCase());

const privateFragment = (text: string): string | undefined => {
  if (CREDENTIAL.test(text)) {
    return 'a credential';
  }
  if (PERSONAL_PATH.test(text) || [homedir(), tmpdir()].some((directory) => isBelowDirectory(directory).test(text))) {
    return 'a host path';
  }
  return [userInfo().username, hostname()].filter(isDistinctive).some((name) => wholeWord(name).test(text))
    ? 'the operator or the machine'
    : undefined;
};

/**
 * Evidence is published with the repository. It is refused, never silently redacted: a value that names the host
 * means a check recorded something it should not have read.
 */
export const assertPublishable = (label: string, evidence: JsonValue): void => {
  const text = canonicalJson(evidence);
  if (Buffer.byteLength(text) > MAX_EVIDENCE_BYTES) {
    throw new VerificationRefusal('evidence.oversized', `${label} is larger than ${MAX_EVIDENCE_BYTES} bytes.`);
  }
  const fragment = privateFragment(text);
  if (fragment !== undefined) {
    throw new VerificationRefusal('evidence.private-text', `${label} names ${fragment}.`);
  }
};
