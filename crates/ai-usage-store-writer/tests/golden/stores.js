/** A store as the golden files hold it: the definitions of its objects, and its rows as SQL literals. */
import { Database } from 'bun:sqlite';

const WITHOUT_ROWID = /WITHOUT ROWID/i;

/** Every object in the order it was created, as places in `definitions`, where those not seen yet are added. */
export const definitionsOf = (database, definitions) =>
  database
    .query('SELECT type, name, tbl_name AS "table", sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid')
    .all()
    .map((object) => {
      const text = JSON.stringify(object);
      const place = definitions.findIndex((known) => JSON.stringify(known) === text);
      return place < 0 ? definitions.push(object) - 1 : place;
    });

/** The rows of each table that has any, in the order they were stored where a table keeps one. */
export const rowsOf = (database) => {
  const rows = {};
  const tables = database.query("SELECT name, sql FROM sqlite_schema WHERE type = 'table' ORDER BY name").all();
  for (const { name, sql } of tables) {
    const columns = database
      .query(`PRAGMA table_info(${name})`)
      .all()
      .map((column) => column.name);
    const values = columns.map((column) => `quote(${column})`).join(" || ', ' || ");
    // Without an order, SQLite takes whichever index it likes best, and another version likes another one.
    const order = WITHOUT_ROWID.test(sql) ? columns.join(', ') : 'rowid';
    const literals = database.query(`SELECT ${values} FROM ${name} ORDER BY ${order}`).values().flat();
    if (literals.length > 0) {
      rows[name] = literals;
    }
  }
  return rows;
};

/** Makes a store. The rows come before the triggers, which would change them. */
export const build = (dbPath, { rows, schema, userVersion }, definitions, change) => {
  const database = new Database(dbPath);
  const objects = schema.map((place) => definitions[place]);
  const make = (isTable) => {
    for (const { sql } of objects.filter(({ type }) => (type === 'table') === isTable)) {
      database.exec(sql);
    }
  };
  database.exec('BEGIN');
  make(true);
  for (const [table, literals] of Object.entries(rows)) {
    for (const values of literals) {
      database.exec(`INSERT INTO ${table} VALUES (${values})`);
    }
  }
  make(false);
  database.exec(`PRAGMA user_version = ${userVersion}; COMMIT`);
  if (change) {
    database.exec(change);
  }
  database.close(true);
};
