/**
 * What the questions of every operation are made with.
 *
 * A question is `{ operation, label, body }`, with the JSON that is sent. A conversation is a generator that gives
 * questions one after the other: `yield` returns what the TypeScript application answered, so a question can go on from
 * an answer. Conversations run side by side. One that changes its store has to be the only one of it.
 */

/** Makes the questions of one operation: `ask(label, body)`. A body that is a text is sent as it is. */
export const asking = (operation) => (label, body) => ({
  body: typeof body === 'string' ? body : JSON.stringify(body),
  label,
  operation,
});

/** Questions that have nothing to do with each other. */
export const separately = (questions) =>
  questions.map((question) =>
    (function* alone() {
      yield question;
    })(),
  );

/** Every page from the first one. `body(cursor)` is the request of a page. */
export function* everyPage(ask, label, body) {
  let cursor = null;
  for (let page = 1; page === 1 || typeof cursor === 'string'; page += 1) {
    const answer = yield ask(`${label}, page ${page}`, body(cursor));
    cursor = answer.data?.nextCursor;
  }
}

const isObject = (value) => value !== null && typeof value === 'object';

/** The place of each member and item of a value, the value itself included. */
export const placesOf = (value, at = []) => [
  at,
  ...(isObject(value) ? Object.entries(value).flatMap(([name, member]) => placesOf(member, [...at, name])) : []),
];

/** A copy of `value` where `change(holder, name)` was done at a place. */
export const changedAt = (value, at, change) => {
  const copy = { value: structuredClone(value) };
  let holder = copy;
  let name = 'value';
  for (const next of at) {
    holder = holder[name];
    name = next;
  }
  change(holder, name);
  return copy.value;
};

const WRONG = [null, 7, 'text', true, [], {}, [null], 1.5, -1, ''];
const BODIES = ['', '1e999', '{', "{'a':1}", '{"a":1,}', 'NaN'];

/**
 * Requests that break the contract of an operation at one place each: a member that is missing, of another type or
 * unknown. `valid` is a request that is answered, with every member that may be there. The members of another request
 * inside it are left alone below `depth`, when that one is broken as the request of its own operation.
 */
export const refused = (ask, valid, depth = Number.POSITIVE_INFINITY) => {
  const questions = BODIES.map((body) => ask(`the body ${body}`, body));
  const changed = (label, at, change) => questions.push(ask(label, JSON.stringify(changedAt(valid, at, change))));
  for (const at of placesOf(valid).filter((candidate) => candidate.length <= depth)) {
    const place = at.join('.') || 'the body';
    for (const wrong of WRONG) {
      changed(`${place} is ${JSON.stringify(wrong)}`, at, (holder, name) => {
        holder[name] = wrong;
      });
    }
    if (at.length > 0) {
      changed(`${place} is missing`, at, (holder, name) =>
        Array.isArray(holder) ? holder.splice(name, 1) : delete holder[name],
      );
    }
    const value = at.reduce((holder, name) => holder[name], valid);
    if (isObject(value) && !Array.isArray(value)) {
      changed(`${place} has a member more`, [...at, 'surprise'], (holder, name) => {
        holder[name] = 1;
      });
    }
  }
  return questions;
};
