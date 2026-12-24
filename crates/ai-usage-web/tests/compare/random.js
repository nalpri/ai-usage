/** What a seed decides. */
import { sequence } from '../golden/sessions.js';

const PRIME = 2_147_483_647;
/** Characters that take one to six bytes in JSON. */
const CHARACTERS = ['a', 'é', '日本', '"', '\\', '\n', '\u0007', '🚀', ' '];

/** `number` tells the sequences of one seed apart. */
export const randomOf = (seed, number) => {
  const below = sequence(1 + ((seed * 1000 + number) % (PRIME - 1)));
  const pick = (items) => items[below(items.length)];
  return {
    below,
    chance: (percent) => below(100) < percent,
    pick,
    /** A text of about so many bytes in JSON. */
    text: (bytes) => {
      const character = pick(CHARACTERS);
      const size = Buffer.byteLength(JSON.stringify(character)) - 2;
      return character.repeat(Math.max(1, Math.floor(bytes / size)));
    },
  };
};
