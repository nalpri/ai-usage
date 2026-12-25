import path from 'node:path';
import type { JsonValue } from '../digest';
import { INNER } from '../sandbox/environment';
import type { Places } from './adapter';
import { INSTALLATION } from './installation';
import { mapStrings } from './opaque';

const REGEXP_SYNTAX = /[.*+?^${}()|[\]\\]/g;
const LOOPBACK = String.raw`(?<=\b(?:127\.0\.0\.1|localhost):)`;

const literally = (text: string): string => text.replace(REGEXP_SYNTAX, String.raw`\$&`);

/** A directory at the start of a path and up to the end of one of its segments. */
const directory = (location: string): RegExp => new RegExp(`(?<![\\w./-])${literally(location)}(?![\\w.-])`, 'g');

/**
 * Names for what the harness assigned: four directories and two ports. Each stands for one place, so a value that
 * points to the wrong one still differs. A port is only recognised behind a loopback address.
 */
const labelsOf = ({ enginePort, home, logs, product, webPort }: Places): (readonly [RegExp, string])[] => [
  [directory(home), '<home>'],
  [directory(INSTALLATION), '<installation>'],
  [directory(logs), '<logs>'],
  [directory(product), '<product>'],
  [new RegExp(`${LOOPBACK}${enginePort}\\b`, 'g'), '<engine-port>'],
  [new RegExp(`${LOOPBACK}${webPort}\\b`, 'g'), '<web-port>'],
];

/**
 * Where a file a scenario names goes, relative to the working directory: below the home directory unless it says so.
 * What every implementation finds at the same place, such as a checkout, is below `<work>`.
 */
export const fileBelowWork = (file: string, { home }: Pick<Places, 'home'>): string => {
  const [root = '', ...rest] = file.split('/');
  const directories: Readonly<Record<string, string>> = { '<installation>': INSTALLATION, '<work>': INNER.work };
  const place = directories[root];
  const placed = place === undefined ? path.posix.join(home, file) : path.posix.join(place, ...rest);
  return path.posix.relative(INNER.work, placed);
};

/**
 * A place in what a scenario says, written as it is named in what is observed. Only the two directories a scenario
 * brings files to can be: the home directory and that of the installation.
 */
export const atPlaces = <Value>(said: Value, { home }: Pick<Places, 'home'>): Value => {
  const written = (location: string) => () => JSON.stringify(location).slice(1, -1);
  // Read back from text and not rebuilt, which keeps what stands in it in its order.
  return JSON.parse(
    JSON.stringify(said).replaceAll('<home>', written(home)).replaceAll('<installation>', written(INSTALLATION)),
  ) as Value;
};

export const labelPlaces = (value: JsonValue, places: Places): JsonValue => {
  const labels = labelsOf(places);
  return mapStrings(value, (text) => labels.reduce((labelled, [place, label]) => labelled.replace(place, label), text));
};
