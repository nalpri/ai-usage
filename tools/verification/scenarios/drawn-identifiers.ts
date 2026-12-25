import { numbered } from './work-writes';

/** The identifiers that the next write draws, and how many were drawn beyond those of every write so far. */
export const drawing = { beyond: 0, next: [] as string[] };

/** In place of the one of `node:crypto` in the writers of the reference, while they record a store. */
export const randomUUID = (): string => {
  const drawn = drawing.next.shift();
  drawing.beyond += drawn === undefined ? 1 : 0;
  return drawn ?? numbered(9, drawing.beyond);
};
