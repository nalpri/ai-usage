/**
 * Writes what the registration of the TypeScript application does to the configuration of a client, for the Rust one to do
 * the same: `bun crates/ai-usage-mcp/tests/golden/make-registration.js`.
 *
 * For each case `registration.json` holds what was there `before`, what is there `after` it where that is not the same,
 * the exit code and both outputs. An entry is a directory, a file or a link, with its permissions, its text or where it
 * leads. For Codex, `answers` holds the script that answers each call, and `asked` the arguments of each. `codex` is the
 * script that runs in place of Codex.
 *
 * `<home>` stands for the home of the case, and `<lock of .codex>` for how the lock of that directory in it is called.
 * `<program>` is the command that starts the server: `"<program>"` is the one text of the Rust command, and the two texts of
 * `bun main.ts` here. Where JSON and Codex keep them apart, they are `"<command>"` and `"<arguments>"`. A run of one letter is
 * written `<x*1000>`. `<ff>` is one byte outside UTF-8.
 *
 * No client is ever touched. The homes are made for the run and removed after it, and everything in them is synthetic.
 */
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, readFile, readlink, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { root, withHome } from './typescript-server.js';

const COMMAND = process.execPath;
const PROGRAM = path.join(root, 'apps/mcp/src/main.ts');
const REGISTER = path.join(root, 'apps/mcp/src/register.ts');
const [COMMAND_TEXT, PROGRAM_TEXT] = [COMMAND, PROGRAM].map((text) => JSON.stringify(text));

const directory = (mode = '755') => ({ kind: 'directory', mode });
const file = (text, mode = '644') => ({ kind: 'file', mode, text });
const link = (target) => ({ kind: 'link', target });

const LOCK = /<lock of ([^>]+)>/u;
/** Each application names its locks like this. */
const lockOf = (directoryOfHome, home) => createHash('sha256').update(path.join(home, directoryOfHome)).digest('hex');

const expanded = (text, home) =>
  text
    .replace(LOCK, (_, locked) => lockOf(locked, home))
    .replaceAll('"<program>"', `${COMMAND_TEXT},${PROGRAM_TEXT}`)
    .replaceAll('"<command>"', COMMAND_TEXT)
    .replaceAll('"<arguments>"', PROGRAM_TEXT)
    .replaceAll('<home>', home)
    .replace(/<(.)\*(\d+)>/gu, (_, letter, count) => letter.repeat(Number(count)));

const BOTH = new RegExp(`${RegExp.escape(COMMAND_TEXT)},\\s*${RegExp.escape(PROGRAM_TEXT)}`, 'gu');
const ARGUMENTS = new RegExp(`\\[\\s*${RegExp.escape(PROGRAM_TEXT)}\\s*\\]`, 'gu');
const shortened = (text, home) =>
  text
    .replace(lockOf('.codex', home), '<lock of .codex>')
    .replace(lockOf('.config/opencode', home), '<lock of .config/opencode>')
    .replace(lockOf('project', home), '<lock of project>')
    .replace(BOTH, '"<program>"')
    .replace(ARGUMENTS, '["<arguments>"]')
    .replaceAll(COMMAND_TEXT, '"<command>"')
    .replaceAll(`${COMMAND} ${PROGRAM}`, '<program>')
    .replaceAll(home, '<home>')
    .replace(/(.)\1{999,}/gu, (run, letter) => `<${letter}*${run.length}>`);

/** Runs as `codex mcp <arguments>`, for `codex` is a link to the shell. It uses nothing but the shell. */
const CODEX = `umask 022
call=0
while [ -e "asked-$call" ]; do call=$((call + 1)); done
printf '%s\\n' "$*" > "asked-$call"
. "./answer-$call"
`;
/** What the tests put beside the configuration, and what the server keeps for itself. */
const OWN = new Set(['programs', 'state', 'temporary', 'work']);

const build = async (home, before, answers) => {
  for (const name of OWN) {
    await mkdir(path.join(home, name), { mode: 0o700 });
  }
  for (const [name, entry] of Object.entries(before)) {
    const place = path.join(home, expanded(name, home));
    await mkdir(path.dirname(place), { recursive: true });
    if (entry.kind === 'directory') {
      await mkdir(place);
    } else if (entry.kind === 'link') {
      await symlink(expanded(entry.target, home), place);
    } else {
      const text = expanded(entry.text, home);
      const [start, end] = text.split('<ff>');
      await writeFile(
        place,
        end === undefined ? text : Buffer.concat([Buffer.from(start), Buffer.from([255]), Buffer.from(end)]),
      );
    }
  }
  if (answers !== undefined) {
    await symlink('/bin/sh', path.join(home, 'programs/codex'));
    await writeFile(path.join(home, 'work/mcp'), CODEX);
    for (const [call, answer] of answers.entries()) {
      await writeFile(path.join(home, `work/answer-${call}`), `${expanded(answer, home)}\n`);
    }
  }
  // At last, since some of them close a directory.
  for (const [name, { mode }] of Object.entries(before).toReversed()) {
    if (mode !== undefined) {
      await chmod(path.join(home, expanded(name, home)), Number.parseInt(mode, 8));
    }
  }
};

/** The text of a file, with `<ff>` for the byte that is none. */
const told = (bytes) => {
  const place = bytes.indexOf(255);
  return place === -1 ? bytes.toString() : `${bytes.subarray(0, place)}<ff>${bytes.subarray(place + 1)}`;
};

/** Everything below the home, opened to be read. */
const found = async (home, place = '') => {
  const entries = {};
  for (const name of (await readdir(path.join(home, place))).toSorted()) {
    const inside = path.join(place, shortened(name, home));
    const whole = path.join(home, place, name);
    const stats = await lstat(whole);
    // biome-ignore lint/suspicious/noBitwiseOperators: the permissions are the low bits
    const mode = (stats.mode & 0o777).toString(8);
    if (stats.isSymbolicLink()) {
      entries[inside] = link(shortened(await readlink(whole), home));
    } else if (stats.isDirectory()) {
      await chmod(whole, 0o700);
      entries[inside] = directory(mode);
      Object.assign(entries, OWN.has(inside) ? {} : await found(home, inside));
    } else {
      await chmod(whole, 0o600);
      entries[inside] = file(shortened(told(await readFile(whole)), home), mode);
    }
  }
  return entries;
};

/** What the case changed: the new entries, and `null` for those that are gone. */
const changes = (before, after) => {
  const isParent = (name) => OWN.has(name) || Object.keys(before).some((other) => other.startsWith(`${name}/`));
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const changed = names.filter((name) => !Bun.deepEquals(before[name], after[name]));
  return Object.fromEntries(
    changed.filter((name) => name in before || !isParent(name)).map((name) => [name, after[name] ?? null]),
  );
};

const register = ({ about, answers, before = {}, environment = {}, line }) =>
  withHome(async (home) => {
    await build(home, before, answers);
    const place = (name) => path.join(home, name);
    const named = Object.entries(environment).map(([name, value]) => [name, expanded(value, home)]);
    const child = Bun.spawn([COMMAND, '--no-env-file', REGISTER, ...line.map((word) => expanded(word, home))], {
      cwd: place('work'),
      env: {
        AI_USAGE_ENGINE_STATE_DIR: place('state'),
        // Bun would leave what it compiled in the home.
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        HOME: home,
        PATH: place('programs'),
        TMPDIR: place('temporary'),
        ...Object.fromEntries(named),
      },
      stderr: 'pipe',
      stdout: 'pipe',
    });
    const [output, errors, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const calls = (await readdir(place('work'))).filter((name) => name.startsWith('asked-')).toSorted();
    const asked = await Promise.all(calls.map((name) => readFile(place(`work/${name}`), 'utf8')));
    return {
      about,
      line,
      environment,
      before,
      answers,
      after: changes(before, await found(home)),
      asked: answers && asked.map((call) => shortened(call.trimEnd(), home)),
      code,
      output,
      errors: shortened(errors, home),
    };
  });

const OPEN_CODE = '.config/opencode';
const JSON_FILE = `${OPEN_CODE}/opencode.json`;
const JSONC_FILE = `${OPEN_CODE}/opencode.jsonc`;
const OURS = '{"type":"local","command":["<program>"]}';
const withServers = (servers) => `{"mcp":{"servers":${servers}}}`;
const REGISTERED = withServers(`{"ai-usage-memory":${OURS}}`);
const ANOTHER = withServers('{"ai-usage-memory":{"type":"local","command":["another"]}}');
const SETTINGS = `{
\t"theme": "caf\\u00e9 \\/ \\ud83d\\ude00 é", "10": [], "2": {}, "numbers": [1.0, 1e3, 0.10, -0, 1E-7, 1e21, 12345678901234567890],
  "mcp": { "timeout": null, "servers": { "other": { "type": "remote", "url": "https://example.test/mcp", "enabled": false } }, "more": [ { "a": [ ] } ] },
  "last": true, "last": false
}`;
const COMMENTED = `{
  // The colours
  "theme": "dark", /* for the evening */
  "mcp": { "servers": {} },
}`;

/** What JavaScript reads, and no text in Rust holds as it is. */
const ODD = '"x":[1e400,-1e400,"\\ud800","\\ude00\\ud83d","<ff>"]';

const LOCKS = 'kept/skills-projection-locks';
const lockFile = (locked) => `${LOCKS}/<lock of ${locked}>.lock`;

const openCode = (about, before, more) => ({ about, before, line: ['opencode'], ...more });
/** One configuration in its usual place. */
const configured = (about, text, more) => openCode(about, { [JSON_FILE]: file(text) }, more);

const OPEN_CODE_CASES = [
  openCode('no file', { [OPEN_CODE]: directory() }),
  configured('settings of the person', SETTINGS),
  openCode('a file that only its owner reads', { [JSON_FILE]: file('{}\n', '600') }),
  configured('no servers yet', '{"mcp":{"timeout":5}}'),
  configured('registered already', REGISTERED),
  configured(
    'registered already, in another order',
    withServers('{"ai-usage-memory":{"command":["<program>"],"type":"local"}}'),
  ),
  configured('another command', ANOTHER),
  configured(
    'a member more',
    withServers('{"ai-usage-memory":{"type":"local","command":["<program>"],"enabled":true}}'),
  ),
  configured('one argument more', withServers('{"ai-usage-memory":{"type":"local","command":["<program>","--more"]}}')),
  configured('an entry that is nothing', withServers('{"ai-usage-memory":null}')),
  configured('an entry in the older place', `{"mcp":{"ai-usage-memory":${OURS}}}`),
  configured('an entry in both places', `{"mcp":{"ai-usage-memory":${OURS},"servers":{"ai-usage-memory":${OURS}}}}`),
  openCode('registered in the other file', {
    [JSON_FILE]: file('{}'),
    [JSONC_FILE]: file(`// Mine\n${REGISTERED.replace(/\}$/u, ',}')}`),
  }),
  openCode('another command in the other file', { [JSON_FILE]: file('{}'), [JSONC_FILE]: file(ANOTHER) }),
  openCode('only the other file', { [JSONC_FILE]: file('{"theme":"x"}') }),
  openCode('both files', { [JSON_FILE]: file('{"a":1}'), [JSONC_FILE]: file(COMMENTED) }),
  openCode('comments', { [JSONC_FILE]: file(COMMENTED) }),
  configured('comments in the plain file', COMMENTED),
  configured('a trailing comma', '{"theme":"x",}'),
  configured('a byte order mark', '\ufeff{}'),
  configured('registered, with comments', `/* Mine */ ${REGISTERED}`),
  configured('odd values', `{${ODD}}`),
  configured('odd values beside the registered server', `{${ODD},${REGISTERED.slice(1)}`),
  configured('odd values and comments', `// Mine\n{${ODD}}`),
  ...[
    '',
    'no JSON',
    '{"theme":"x"',
    '[]',
    '3',
    'null',
    '{"mcp":3}',
    '{"mcp":null}',
    '{"mcp":{"servers":[]}}',
    '{"mcp":{"servers":1e400}}',
    '{} /*',
  ].map((text) => configured(`a file that is no configuration: ${text}`, text)),
  openCode('no configuration in the other file', { [JSON_FILE]: file('{}'), [JSONC_FILE]: file('// Mine') }),
  configured('the largest file', '{"x":"<x*1048568>"}'),
  configured('a file that is too large', '{"x":"<x*1048569>"}'),
  openCode('another file that is too large', { [JSON_FILE]: file('{}'), [JSONC_FILE]: file('{"x":"<x*1048569>"}') }),
  openCode('a link in place of the file', {
    [JSON_FILE]: link('elsewhere.json'),
    [`${OPEN_CODE}/elsewhere.json`]: file('{}'),
  }),
  openCode('a link that leads nowhere', { [JSON_FILE]: link('elsewhere.json') }),
  openCode('a link in place of the other file', { [JSON_FILE]: file('{}'), [JSONC_FILE]: link('opencode.json') }),
  openCode('a directory in place of the file', { [JSON_FILE]: directory() }),
  openCode('no directory', {}),
  openCode('a file in place of the directory', { [OPEN_CODE]: file('') }),
  openCode('a file above the directory', { '.config': file('') }),
  openCode('a link in place of the directory', { elsewhere: directory(), [OPEN_CODE]: link('<home>/elsewhere') }),
  openCode('a link above the directory', { '.config': link('elsewhere'), 'elsewhere/opencode': directory() }),
  openCode('a link that leads to no directory', { [OPEN_CODE]: link('<home>/elsewhere') }),
  openCode('a directory that nobody may search', { [OPEN_CODE]: directory('600'), [JSON_FILE]: file('{}') }),
  openCode('a closed directory above it', { '.config': directory('0'), [OPEN_CODE]: directory() }),
  openCode('a file that nobody may read', { [JSON_FILE]: file('{}', '0') }),
  openCode('another file that nobody may read', { [JSON_FILE]: file('{}'), [JSONC_FILE]: file('{}', '0') }),
  openCode('a file that nobody may write', { [JSON_FILE]: file('{}', '444') }),
  openCode('a file that nobody may write, registered already', { [JSON_FILE]: file(REGISTERED, '444') }),
  openCode('a directory that nobody may write', { [OPEN_CODE]: directory('555'), [JSON_FILE]: file('{}') }),
  openCode('an empty directory that nobody may write', { [OPEN_CODE]: directory('555') }),
  // Where the configuration is
  ...[
    ['its own variable', { OPENCODE_CONFIG_DIR: '<home>/elsewhere', XDG_CONFIG_HOME: '<home>/wrong' }],
    ['its own variable, not resolved', { OPENCODE_CONFIG_DIR: '<home>/x/.././elsewhere/' }],
    ['a relative path', { OPENCODE_CONFIG_DIR: 'elsewhere' }],
    ['the directory of all configurations', { OPENCODE_CONFIG_DIR: '', XDG_CONFIG_HOME: '<home>/other' }],
    ['a relative directory of all configurations', { XDG_CONFIG_HOME: 'other' }],
    ['empty variables', { OPENCODE_CONFIG_DIR: '', XDG_CONFIG_HOME: '' }],
    ['another home', { AI_USAGE_HOME: '<home>/other' }],
  ].map(([about, environment]) =>
    openCode(
      about,
      {
        [OPEN_CODE]: directory(),
        elsewhere: directory(),
        'other/.config/opencode': directory(),
        'other/opencode': directory(),
      },
      { environment },
    ),
  ),
  ...[
    ['a file that is named', '<home>/project/opencode.json'],
    ['a file with comments that is named', '<home>/project/opencode.jsonc'],
    ['a path that is not resolved', '<home>/project/../project/./opencode.json'],
    ['a relative file', 'opencode.json'],
    ['a file of another name', '<home>/project/config.json'],
    ['a file of no known name in a missing directory', '<home>/missing/config.json'],
    ['a file in a missing directory', '<home>/missing/opencode.json'],
  ].map(([about, name]) =>
    openCode(about, { 'project/opencode.jsonc': file('{"theme":"x"}') }, { line: ['opencode', name] }),
  ),
  openCode(
    'the other file of the same directory',
    { 'project/opencode.json': file(ANOTHER) },
    {
      line: ['opencode', '<home>/project/opencode.jsonc'],
    },
  ),
  // What is no way to ask
  openCode(
    'two files',
    { project: directory() },
    {
      line: ['opencode', '<home>/project/opencode.json', '<home>/project/opencode.jsonc'],
    },
  ),
  openCode('an unknown client', { [OPEN_CODE]: directory() }, { line: ['nothing'] }),
  openCode('no client', { [OPEN_CODE]: directory() }, { line: [] }),
  // The state directory, which has the locks of both applications
  openCode(
    'a relative state directory',
    { [OPEN_CODE]: directory() },
    {
      environment: { AI_USAGE_ENGINE_STATE_DIR: 'state' },
    },
  ),
  ...[
    ['no state directory yet', {}, '<home>/made/state'],
    ['a state directory that others may read', { kept: directory() }],
    ['a state directory that nobody may write', { kept: directory('555') }],
    ['a file in place of the state directory', { kept: file('') }],
    ['a link in place of the state directory', { elsewhere: directory(), kept: link('elsewhere') }],
    ['locks that others may read', { kept: directory(), [LOCKS]: directory() }],
    ['a link in place of the locks', { elsewhere: directory(), kept: directory(), [LOCKS]: link('../elsewhere') }],
    ['a file in place of the locks', { kept: directory(), [LOCKS]: file('') }],
    [
      'a link in place of the lock',
      { kept: directory(), [LOCKS]: directory('700'), [lockFile(OPEN_CODE)]: link('nowhere') },
    ],
    ['the state in the directory of the configuration', {}, `<home>/${OPEN_CODE}`],
  ].map(([about, before, state = '<home>/kept']) =>
    openCode(about, { [OPEN_CODE]: directory(), ...before }, { environment: { AI_USAGE_ENGINE_STATE_DIR: state } }),
  ),
  openCode(
    'the state in a directory of the configuration that nobody may write',
    { [OPEN_CODE]: directory('555') },
    {
      environment: { AI_USAGE_ENGINE_STATE_DIR: `<home>/${OPEN_CODE}` },
    },
  ),
];

const PROJECT = 'project/.mcp.json';
const json = (about, before, line = [`<home>/${PROJECT}`], environment = {}) => ({
  about,
  before,
  line: ['json', ...line],
  environment,
});
const project = (about, text, mode) => json(about, { [PROJECT]: file(text, mode) });
const named = (entry) => `{"mcpServers":{"ai-usage-memory":${entry}}}`;
const MANAGED = named('{"args":["<arguments>"],"command":"<command>"}');
const PROJECT_SETTINGS = `{
  "b": 1, "1": 2, "mcp": null, "path": "caf\\u00e9 \\/ \\ud83d\\ude00",
  "mcpServers": {"other": {"command":"other","args":[]}, "10": true, "2": false, "01": null},
  "last": [{"b":1,"1":2},1.0,1e21,0.10,-0,1e-7,12345678901234567890], "b": 3
}`;
const JSON_CASES = [
  json('no file', { project: directory() }),
  json('only the named file', { [PROJECT]: file(MANAGED) }, ['<home>/project/mcp.json']),
  json('a path with dots', { project: directory() }, ['<home>/missing/../project/./.mcp.json']),
  project('an empty object', '{}'),
  project('a finite number and complete characters', '{"x":[1e300,"\\ud800\\udc00","�"]}'),
  project('an empty server map', '{"mcpServers":{}}\r\n', '664'),
  project('other settings and servers', PROJECT_SETTINGS),
  project('a read-only file in a writable directory', '{}', '444'),
  project('registered already', MANAGED),
  project('registered in another order', named('{"command":"<command>","args":["<arguments>"]}')),
  project('another command', named('{"args":["<arguments>"],"command":"another"}')),
  project('other arguments', named('{"args":["another"],"command":"<command>"}')),
  project('a member more', named('{"args":["<arguments>"],"command":"<command>","enabled":true}')),
  project('no arguments member', named('{"command":"<command>"}')),
  project('a null entry', named('null')),
  project('comments', `// Mine\n${MANAGED}`),
  project('a trailing comma', '{"mcpServers":{},}'),
  project('a byte order mark', '\ufeff{}'),
  project('odd values', `{${ODD}}`),
  project('odd values beside the registered server', `{${ODD},${MANAGED.slice(1)}`),
  ...[
    '',
    '[]',
    'null',
    '3',
    '{"mcpServers":null}',
    '{"mcpServers":[]}',
    '{"mcpServers":3}',
    '{"mcpServers":1e400}',
  ].map((text) => project(`no configuration: ${text}`, text)),
  project('the largest file', '{"x":"<x*1048568>"}'),
  // Its first MiB is valid JSON even if a reader truncates it.
  project('a file that is too large', '{"x":"<x*1048568>"} '),
  project('a file that nobody may read', '{}', '0'),
  json('a directory that nobody may write', { project: directory('555'), [PROJECT]: file('{}') }),
  json('a link in place of the file', { [PROJECT]: link('actual'), 'project/actual': file('{}') }),
  json('a directory in place of the file', { [PROJECT]: directory() }),
  json('a link in place of the directory', { elsewhere: directory(), project: link('elsewhere') }),
  json('a link above the directory', { 'elsewhere/project': directory(), parent: link('elsewhere') }, [
    '<home>/parent/project/.mcp.json',
  ]),
  json('no directory', {}),
  json('another name', { project: directory() }, ['<home>/project/settings.json']),
  json('a relative path', { project: directory() }, ['../project/.mcp.json']),
  json('no path', {}, []),
  json('two paths', { project: directory() }, [`<home>/${PROJECT}`, '<home>/project/mcp.json']),
  ...['project', '.codex'].map((locked) =>
    json(
      `a link in place of the lock of ${locked}`,
      { project: directory(), kept: directory(), [LOCKS]: directory('700'), [lockFile(locked)]: link('nowhere') },
      ['<home>/project/.mcp.json'],
      { AI_USAGE_ENGINE_STATE_DIR: '<home>/kept' },
    ),
  ),
];

const CONFIGURATION = '.codex/config.toml';
const TOML = '# Mine\nmodel = "x"\n';
const EMPTY = { [CONFIGURATION]: file(TOML, '600') };
const server = (changed = {}, transport = {}) =>
  JSON.stringify({
    name: 'ai-usage-memory',
    enabled: true,
    transport: { type: 'stdio', command: '<command>', args: ['<arguments>'], env: null, ...transport },
    auth_status: 'unsupported',
    ...changed,
  });
const says = (...servers) => `printf '%s\\n' '[${servers.join(',')}]'`;
const OTHER_SERVER =
  '{"name":"other","enabled":true,"transport":{"type":"streamable_http","url":"https://example.test"}}';
/** As Codex does it, to its own file. */
const ADDS = `printf '[mcp_servers.ai-usage-memory]\\n' >> "$HOME/${CONFIGURATION}"; echo Added`;

const codex = (about, answers, before = EMPTY, more = {}) => ({ about, answers, before, line: ['codex'], ...more });
const CODEX_CASES = [
  codex('Codex has no servers', [says(), ADDS, says(server())]),
  codex('Codex has another server', [says(OTHER_SERVER), ADDS, says(OTHER_SERVER, server())]),
  codex('Codex has no configuration', [says(), ADDS, says(server())], { '.codex': directory() }),
  codex('Codex has the server', [says(OTHER_SERVER, server())]),
  codex('Codex has another command', [says(server({}, { command: 'another' }))]),
  codex('Codex has another argument', [says(server({}, { args: ['another'] }))]),
  codex('Codex has the server switched off', [says(server({ enabled: false }))]),
  codex('Codex has a server of another kind', [says(server({}, { type: 'streamable_http' }))]),
  codex('Codex has a server without a transport', [says(server({ transport: null }))]),
  codex('Codex does not list its servers', [`${says()}; exit 1`]),
  codex('Codex lists something else', ["echo '{}'"]),
  codex('Codex says something else', ['echo No servers']),
  codex('Codex refuses the server', [says(), 'exit 3']),
  codex('Codex forgets the server', [says(), ADDS, says()]),
  codex('Codex adds another command', [says(), ADDS, says(server({}, { command: 'another' }))]),
  codex('the configuration changes meanwhile', [`printf 'x = 1\\n' >> "$HOME/${CONFIGURATION}"; ${says()}`, ADDS]),
  codex('Codex is not there', undefined),
  codex('Codex was never used', [], {}),
  codex('a link in place of the directory of Codex', [], { '.codex': link('elsewhere'), elsewhere: directory() }),
  codex('a link in place of the configuration of Codex', [], { [CONFIGURATION]: link('<home>/x'), x: file(TOML) }),
  ...[
    ['another home of Codex', '<home>/project/.codex'],
    ['a home of Codex with another name', '<home>/elsewhere'],
    ['a relative home of Codex', '.codex'],
    ['an empty home of Codex', ''],
  ].map(([about, home]) =>
    codex(
      about,
      [says(server())],
      { ...EMPTY, elsewhere: directory(), 'project/.codex': directory() },
      {
        environment: { CODEX_HOME: home },
      },
    ),
  ),
  codex('a file for Codex', [], EMPTY, { line: ['codex', '<home>/.codex/config.toml'] }),
  codex(
    'a link in place of the lock of Codex',
    [],
    { ...EMPTY, kept: directory(), [LOCKS]: directory('700'), [lockFile('.codex')]: link('nowhere') },
    { environment: { AI_USAGE_ENGINE_STATE_DIR: '<home>/kept' } },
  ),
];

const recorded = async (cases) => {
  const texts = [];
  for (const given of cases) {
    texts.push(JSON.stringify(await register(given), null, 1));
  }
  return `[\n${texts.join(',\n')}\n]`;
};
const withOpenCode = await recorded(OPEN_CODE_CASES);
const withCodex = await recorded(CODEX_CASES);
const withJson = await recorded(JSON_CASES);
await Bun.write(
  path.join(import.meta.dir, 'registration.json'),
  `{\n"codex": ${JSON.stringify(CODEX)},\n"withOpenCode": ${withOpenCode},\n"withCodex": ${withCodex},\n"withJson": ${withJson}\n}\n`,
);
