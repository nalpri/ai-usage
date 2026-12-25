/** Everything that can be found where a `SKILL.md` is edited, whether an edit leaves it or not. */
import { createHash } from 'node:crypto';

const base = 'the old text\n';
const next = 'the new text\n';
const other = 'the text of somebody else\n';

const claimPath = '.SKILL.md.ai-usage.claim';
const temporaryPath = '.SKILL.md.ai-usage.an-edit.tmp';
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const journalOf = (phase) => ({
  path: '.SKILL.md.ai-usage.journal.json',
  text: `${JSON.stringify({
    baseSha256: sha256(base),
    newSha256: sha256(next),
    operationId: 'an-edit',
    phase,
    tempName: temporaryPath,
    version: 1,
  })}\n`,
});

const journals = [undefined, ...['prepared', 'claimed', 'published', 'torn'].map(journalOf)];
const claims = [
  undefined,
  ...[base, next, other].map((text) => ({ path: claimPath, text })),
  { link: 'SKILL.md', path: claimPath },
];
const temporaries = [undefined, ...[next, 'the ne'].map((text) => ({ path: temporaryPath, text }))];
const markdowns = [
  undefined,
  ...[base, next, other].map((text) => ({ path: 'SKILL.md', text })),
  { path: 'SKILL.md', same: claimPath },
  { path: 'SKILL.md', same: temporaryPath },
];

/** The entries of each of them, as `disk.js` plants them. */
export const everyRest = () => {
  const all = [];
  for (const journal of journals) {
    for (const claim of claims) {
      for (const temporary of temporaries) {
        for (const markdown of markdowns) {
          const entries = [journal, claim, temporary, markdown].filter((entry) => entry !== undefined);
          const hasOther = entries.some((entry) => entry.path === markdown?.same && entry.text !== undefined);
          if (markdown?.same === undefined || hasOther) {
            all.push(entries);
          }
        }
      }
    }
  }
  return all;
};
