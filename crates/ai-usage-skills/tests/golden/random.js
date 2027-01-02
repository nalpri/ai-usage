/** Random numbers that are the same ones every time. */
export const randomFrom = (seed) => {
  let state = seed;
  const next = () => {
    // The generator of Park and Miller, whose products a double holds exactly.
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  const below = (count) => Math.floor(next() * count);
  const oneOf = (choices) => choices[below(choices.length)];
  return {
    below,
    chance: (share) => next() < share,
    oneOf,
    /** Some of them, in their order. */
    someOf: (choices, share) => choices.filter(() => next() < share),
    /** One of `[weight, choice]`. */
    weighted: (choices) => {
      let rest = next() * choices.reduce((sum, [weight]) => sum + weight, 0);
      for (const [weight, choice] of choices) {
        rest -= weight;
        if (rest < 0) {
          return choice;
        }
      }
      return choices.at(-1)[1];
    },
  };
};
