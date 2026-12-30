/** The questions, the library and the history of the Skills for one seed. */
import { Database } from 'bun:sqlite';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { asking, refused, separately } from './questions.js';

const observations = asking('skills.observations');

export const skillConversations = ({ store }) =>
  separately([observations('local use', {}), ...(store.number === 0 ? refused(observations, {}) : [])]);

/** Both servers read this library. In the first store one of its Skills is linked everywhere and was never used. */
const LIBRARY = ['read', 'review', 'spare', ...Array.from({ length: 12 }, (_, index) => `test-${index}`)];
const SPARE = 'spare';
const PRODUCERS = ['claude', 'codex', 'opencode'];
const PAST = '2026-01-01T00:00:00.000Z';
/** Neither server is slow enough for this to be old. */
const FUTURE = '2100-01-01T00:00:00.000Z';

const text = (name) => `---\nname: ${name}\ndescription: To ${name}\n---\n`;

/** Writes the library beside a store, and the settings that name it. */
export const plantSkills = async (directory, random, { isSound }) => {
  const at = (...names) => path.join(directory, ...names);
  const write = async (place, content) => {
    await mkdir(path.dirname(place), { recursive: true });
    await writeFile(place, content);
  };
  const isUsual = (name, percent) => (isSound && name === SPARE) || random.chance(percent);
  const targets = ['claude', 'agents', 'other'];
  for (const target of targets) {
    await mkdir(at('targets', target), { recursive: true });
  }
  const disabled = [];
  for (const name of LIBRARY.filter((skill) => isUsual(skill, 80))) {
    // One that has another name than its directory is wrong, and may be linked all the same.
    await write(at('library', 'skills', name, 'SKILL.md'), text(isUsual(name, 85) ? name : 'another-name'));
    if (!isUsual(name, 85)) {
      disabled.push(name);
    }
    for (const target of targets) {
      if (isUsual(name, 80)) {
        await symlink(at('library', 'skills', name), at('targets', target, name));
      } else if (random.chance(30)) {
        await write(at('targets', target, name, 'SKILL.md'), text(name));
      }
    }
  }
  await write(at('targets', 'claude', 'test-20', 'SKILL.md'), text('test-20'));
  await write(at('project', '.claude', 'skills', 'test-21', 'SKILL.md'), text('test-21'));
  await write(
    at('library', '.skill-tracker', 'state.json'),
    JSON.stringify({
      skillEnabledByName: Object.fromEntries(disabled.map((name) => [name, false])),
      skillOriginByName: {},
      version: 1,
    }),
  );
  const settings = {
    skills: {
      projectPaths: [at('project')],
      sourceRepoPath: at('library'),
      targets: Object.fromEntries(
        targets.map((name) => [
          name,
          { enabled: isSound || random.chance(80), kind: 'custom', path: at('targets', name), scope: 'system' },
        ]),
      ),
    },
    sourcePolicies: Object.fromEntries(
      PRODUCERS.map((name) => [`${name}.sessions`, { enabled: isSound || random.chance(85) }]),
    ),
  };
  await writeFile(at('config.json'), JSON.stringify(settings), { mode: 0o600 });
};

/** Use a separate sequence so the presence of Skills changes none of the other questions. */
export const observeSkills = (file, random, { isSound }) => {
  const database = new Database(file);
  const insert = database.query(`INSERT INTO skill_observations VALUES
    (NULL,?,?,?,?,'session',?,?,NULL,?,NULL,NULL,'first','last')`);
  const pass = database.query('INSERT INTO skill_observation_collection_state VALUES (?,?,?,?,?,?,?)');
  const some = (percent) => (!isSound && random.chance(percent) ? 1 : 0);
  database.transaction(() => {
    for (let index = 0; index < 150; index += 1) {
      insert.run(
        random.pick(['claude', 'codex', 'opencode', 'another']),
        random.pick(['read', 'review', 'plugin:inspect', 'écrire', `test-${random.below(50)}`]),
        random.pick(['inferred', 'declared', 'exposed']),
        random.chance(80) ? 'machine-a' : 'machine-b',
        String(index),
        new Date(random.below(1_000_000)).toISOString(),
        random.chance(40) ? `/synthetic/${random.text(12)}` : null,
      );
    }
    for (const producer of PRODUCERS.filter(() => some(8) === 0)) {
      const collected = some(12) === 0 ? FUTURE : PAST;
      pass.run('machine-a', producer, some(5), some(5), some(5), some(5), collected);
    }
  })();
  database.close(true);
};
