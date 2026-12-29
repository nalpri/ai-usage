/** The questions and the history of the Skills for one seed. */
import { Database } from 'bun:sqlite';
import { asking, refused, separately } from './questions.js';

const observations = asking('skills.observations');

export const skillConversations = ({ store }) =>
  separately([observations('local use', {}), ...(store.number === 0 ? refused(observations, {}) : [])]);

/** Use a separate sequence so the presence of Skills changes none of the other questions. */
export const observeSkills = (file, random) => {
  const database = new Database(file);
  const insert = database.query(`INSERT INTO skill_observations VALUES
    (NULL,?,?,?,?,'session',?,?,NULL,?,NULL,NULL,'first','last')`);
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
  })();
  database.close(true);
};
