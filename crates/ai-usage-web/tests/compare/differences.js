/** Where two JSON values differ. */

/** The first ones are enough: they often have one cause. */
const LIMIT = 4;

const kindOf = (value) => {
  if (value === null) {
    return 'null';
  }
  return Array.isArray(value) ? 'array' : typeof value;
};

/**
 * The first places where `candidate` is not `reference`. The order of members does not count, the one of items does, and
 * so does whether a member is there. A value that is missing is `undefined`.
 */
export const differences = (reference, candidate, path = '$') => {
  const kind = kindOf(reference);
  if (kind !== kindOf(candidate) || (kind !== 'array' && kind !== 'object')) {
    return Object.is(reference, candidate) ? [] : [{ candidate, path, reference }];
  }
  const found = [];
  if (kind === 'array' && reference.length !== candidate.length) {
    found.push({ candidate: candidate.length, path: `${path}.length`, reference: reference.length });
  }
  for (const name of new Set([...Object.keys(reference), ...Object.keys(candidate)])) {
    if (found.length >= LIMIT) {
      break;
    }
    const at = kind === 'array' ? `${path}[${name}]` : `${path}.${name}`;
    found.push(...differences(reference[name], candidate[name], at));
  }
  return found.slice(0, LIMIT);
};
