/** Random trees with a library, targets and projects as people have them, and as they should not be. */
import { createHash } from 'node:crypto';

const skillNames = ['alpha', 'beta-2', 'gamma', 'z-last'];
const otherNames = ['Bad Name', 'a--b', 'é', '1st', 'with\nline', '..hidden', 'UPPER'];
const words = ['one ', 'two\t', 'three\n', '\u00a0', '\ufeff', 'é ', '\u0085', '\r\n', '🙂 ', '- ', ': ', '"', "'"];
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const base64 = (bytes) => Buffer.from(bytes).toString('base64');

const fieldLines = [
  'name: NAME',
  'name: "NAME"',
  'name: another-one',
  'name: ',
  "name: ''",
  'name: true',
  'description: What it is for',
  "description: 'Quoted: with a colon'",
  'description: "one mark',
  'description: "',
  'description:',
  'description: >-\n  folded text\n  over lines',
  'description: false',
  '\u00a0description\u00a0: \u00a0odd blanks\u00a0',
  'disable-model-invocation: true',
  'disable-model-invocation: "true"',
  'disable-model-invocation: false',
  'allowed-tools:\n  - Read\n  -\n  -  Grep  \n\t- Bash',
  'allowed-tools:\n\n  - Read',
  'metadata:\n  key: value',
  'license: MIT',
  'made-up: 3',
  'made-up:',
  ': no key',
  '  indented: yes',
  '\ttab: yes',
  '# a remark',
  '- a list: item',
  'no colon',
  '',
  '   ',
  'name: ends with a return\r',
  '--- not the end',
];

const fieldsFrom = (random) => random.someOf(fieldLines, 0.2).join('\n');

const bodyFrom = (random) =>
  Array.from({ length: random.below(12) }, () => random.oneOf(words)).join('') + random.oneOf(['', '\n', '# End\n']);

const markdownFrom = (random, name) =>
  random
    .weighted([
      [8, () => `---\n${fieldsFrom(random)}\n---\n${bodyFrom(random)}`],
      [3, () => `---\nname: NAME\ndescription: What it is for\n---\n${bodyFrom(random)}`],
      [1, () => `---\r\n${fieldsFrom(random)}\r\n---\r\n${bodyFrom(random)}`],
      [1, () => `---\n${fieldsFrom(random)}\n---${random.oneOf(['', '\r\n', '\r', '\n\n', '-- more', ' text'])}`],
      [1, () => `\ufeff---\n${fieldsFrom(random)}\n---\n${bodyFrom(random)}`],
      [1, () => `---\n${fieldsFrom(random)}`],
      [1, () => '---\n---\n'],
      [1, () => bodyFrom(random)],
      [1, () => ''],
    ])()
    .replaceAll('NAME', name);

export const textsOfMarkdown = (random) => [
  ...fieldLines.map((line) => `---\n${line}\n---\nText\n`.replaceAll('NAME', 'example-skill')),
  ...Array.from({ length: 120 }, () => markdownFrom(random, 'example-skill')),
];

/** What an edit of a `SKILL.md` leaves when it is cut off, and what looks alike. */
const restsOfEdit = (random, directory, markdown) => {
  const base = random.chance(0.93) ? markdown : 'another text\n';
  const next = 'the new text\n';
  const operation = random.weighted([
    [12, '5f0c2b1e-0000-4000-8000-000000000001'],
    [2, 'a'],
    [1, 'UPPER'],
    [1, '../out'],
    [1, ''],
  ]);
  const temporary = `.SKILL.md.ai-usage.${operation}.tmp`;
  const journal = {
    baseSha256: sha256(base),
    newSha256: sha256(next),
    operationId: operation,
    phase: random.oneOf(['prepared', 'claimed', 'claimed', 'published', 'done']),
    tempName: random.chance(0.95) ? temporary : '.SKILL.md.ai-usage.b.tmp',
    version: random.chance(0.95) ? 1 : 2,
  };
  const at = (name) => `${directory}/${name}`;
  const claim = at('.SKILL.md.ai-usage.claim');
  const file = { path: at('SKILL.md'), text: markdown };
  const claimed = { path: claim, text: random.chance(0.93) ? base : 'a third text\n' };
  const written = { path: at(temporary), text: random.chance(0.93) ? next : 'half of th' };
  const canBeWritten = !(operation.includes('/') || operation === '');
  const entries = random.weighted([
    [2, [file]],
    [2, [{ ...file, text: next }]],
    [3, [claimed]],
    [3, [claimed, { path: file.path, same: claim }]],
    [2, [claimed, file]],
    [3, canBeWritten ? [claimed, written] : [claimed]],
    [3, canBeWritten ? [claimed, written, { path: file.path, same: written.path }] : [claimed, file]],
    [2, canBeWritten ? [written, { path: file.path, same: written.path }] : [file]],
    [1, canBeWritten ? [written, { ...file, text: next }] : []],
    [1, [{ path: claim, link: 'SKILL.md' }, file]],
    [1, [{ path: claim }, file]],
  ]);
  if (random.chance(0.85)) {
    entries.push({
      path: at('.SKILL.md.ai-usage.journal.json'),
      text: random.chance(0.95) ? `${JSON.stringify(journal)}\n` : '{',
    });
  }
  return entries;
};

const referencesOf = (random, directory) => {
  const entries = [];
  const add = (name, entry) => entries.push({ path: `${directory}/${name}`, ...entry });
  if (random.chance(0.4)) {
    add('notes.md', { text: 'a word ', times: 1 + random.below(40) });
  }
  if (random.chance(0.4)) {
    add('references');
    add('references/B.md', { text: bodyFrom(random) });
    add('references/a.md', { text: 'much to read ', times: 1 + random.below(2000) });
    add('references/é.txt', { text: 'x' });
    add('references/SKILL.md', { text: 'not counted' });
    add('references/link.md', { link: 'a.md' });
    add('references/loop', { link: '..' });
  }
  if (random.chance(0.2)) {
    add('picture.png', { bytes: base64([137, 80, 78, 71, 0, 1, 2]) });
    add('latin.txt', { bytes: base64([233, 32, 255, 254, 32, 97]) });
  }
  if (random.chance(0.1)) {
    add('large.txt', { text: 'x', times: random.oneOf([200_000, 200_001]) });
  }
  if (random.chance(0.15)) {
    const ignored = random.oneOf(['node_modules', '.git', 'dist', 'build', '.turbo', 'styled-system']);
    add(ignored);
    add(`${ignored}/file.js`, { text: 'not counted' });
  }
  if (random.chance(0.08)) {
    add('closed', { mode: 0 });
  }
  if (random.chance(0.08)) {
    add('closed.md', { mode: 0, text: 'nobody reads this' });
  }
  if (random.chance(0.05)) {
    const deep = Array.from({ length: random.oneOf([64, 65]) }, () => 'd').join('/');
    add(deep);
    add(`${deep}/bottom.md`, { text: 'far down' });
  }
  if (random.chance(0.05)) {
    entries.push({ name: base64([97, 255, 98]), path: directory, text: 'a name that is no text' });
  }
  return entries;
};

const skillAt = (random, directory, name) => {
  const file = `${directory}/SKILL.md`;
  const markdown = markdownFrom(random, name);
  const entries = random.weighted([
    [12, () => [{ path: file, text: markdown }]],
    [6, () => restsOfEdit(random, directory, markdown)],
    [1, () => []],
    [1, () => [{ link: 'other.md', path: file }]],
    [1, () => [{ path: file }]],
    [1, () => [{ mode: 0, path: file, text: markdown }]],
    [1, () => [{ path: file, text: 'x', times: random.oneOf([262_144, 262_145]) }]],
    [1, () => [{ bytes: base64([45, 45, 45, 10, 110, 97, 109, 101, 58, 255, 10, 45, 45, 45, 10, 254]), path: file }]],
  ])();
  return [
    { mode: random.chance(0.04) ? 0o555 : 0o755, path: directory },
    ...entries,
    ...(random.chance(0.5) ? referencesOf(random, directory) : []),
  ];
};

const stateFrom = (random) => {
  const enabled = Object.fromEntries(
    random.someOf([...skillNames, 'gone'], 0.5).map((name) => [name, random.chance(0.4)]),
  );
  const document = random.weighted([
    [10, { skillEnabledByName: enabled, version: 1 }],
    [
      8,
      { skillEnabledByName: enabled, skillOriginByName: { alpha: 'here', gamma: 4, 'Bad Name': 'there' }, version: 1 },
    ],
    [1, { skillEnabledByName: enabled, skillOriginByName: 'here', version: 1 }],
    [1, { skillEnabledByName: { ...enabled, 'Bad Name': true }, version: 1 }],
    [1, { skillEnabledByName: { ...enabled, alpha: 1 }, version: 1 }],
    [1, { skillEnabledByName: enabled, version: 2 }],
    [1, []],
  ]);
  // JavaScript puts a name that is a number before the others, wherever it is written.
  const text = `${JSON.stringify(document, null, 2)}\n`.replace('"Bad Name": "there"', '"Bad Name": "there", "7": 7');
  const directory = 'library/.skill-tracker';
  const file = `${directory}/state.json`;
  return random.weighted([
    [4, () => []],
    [
      10,
      () => [
        { mode: 0o700, path: directory },
        { mode: 0o600, path: file, text },
      ],
    ],
    [1, () => [{ path: directory }]],
    [1, () => [{ path: directory }, { path: file, text: random.oneOf(['', '{', `\ufeff${text}`]) }]],
    [
      1,
      () => [
        { path: 'elsewhere/state' },
        { path: 'elsewhere/state/state.json', text },
        { link: '../elsewhere/state', path: directory },
      ],
    ],
    [
      1,
      () => [
        { path: directory },
        { path: 'elsewhere/state.json', text },
        { link: '<root>/elsewhere/state.json', path: file },
      ],
    ],
    [1, () => [{ path: directory, text }]],
    [1, () => [{ path: directory }, { path: file }]],
  ])();
};

const libraryFrom = (random) => {
  const skills = 'library/skills';
  const place = random.weighted([
    [14, [{ path: skills }]],
    [1, [{ path: 'elsewhere/skills' }, { link: '../elsewhere/skills', path: skills }]],
    [1, [{ path: 'library/other' }, { link: 'other', path: skills }]],
    [1, [{ path: skills, text: 'a file' }]],
    [1, []],
  ]);
  const entries = [{ path: 'library' }, ...place];
  if (place.length > 0 && place[0].text === undefined) {
    const directory = place[0].path;
    for (const name of random.someOf(skillNames, 0.75)) {
      entries.push(...skillAt(random, `${directory}/${name}`, name));
    }
    for (const name of random.someOf(otherNames, 0.05)) {
      entries.push(...skillAt(random, `${directory}/${name}`, name));
    }
    if (random.chance(0.2)) {
      entries.push(
        { path: `${directory}/README.md`, text: 'no Skill' },
        { link: 'alpha', path: `${directory}/linked` },
        { path: `${directory}/empty` },
      );
    }
  }
  entries.push(...stateFrom(random));
  return entries;
};

/** What stands for a Skill where a link to it belongs. The directory is `up` levels below the root. */
const standIn = (random, place, name, up) =>
  random.weighted([
    [6, () => [{ link: `<root>/library/skills/${name}`, path: place }]],
    [2, () => [{ link: `${'../'.repeat(up)}library/skills/${name}`, path: place }]],
    [1, () => [{ link: `<root>/library/./skills//${name}/`, path: place }]],
    [1, () => [{ link: '<root>/library/skills/not-there', path: place }]],
    [1, () => [{ link: '<root>/elsewhere', path: place }]],
    [1, () => [{ link: name, path: place }]],
    [2, () => skillAt(random, place, name)],
    [1, () => [{ path: place, text: 'a file' }]],
    [5, () => []],
  ])();

const targetAt = (random, directory) => {
  const place = random.weighted([
    [10, [{ mode: random.oneOf([0o755, 0o755, 0o700]), path: directory }]],
    [1, [{ mode: 0o111, path: directory }]],
    [1, [{ mode: 0o444, path: directory }]],
    [1, [{ mode: 0, path: directory }]],
    [1, [{ path: `${directory}-real` }, { link: `<root>/${directory}-real`, path: directory }]],
    [1, [{ path: directory, text: 'a file' }]],
    [3, []],
  ]);
  if (place.length === 0 || place[0].text !== undefined) {
    return place;
  }
  const entries = [...place];
  for (const name of skillNames) {
    entries.push(...standIn(random, `${place[0].path}/${name}`, name, directory.split('/').length));
  }
  for (const name of random.someOf(['own-skill', 'Z', 'a', 'é', '.alpha.old'], 0.2)) {
    entries.push(
      random.weighted([
        [2, { path: `${place[0].path}/${name}` }],
        [1, { path: `${place[0].path}/${name}`, text: 'a file' }],
        [1, { link: 'nowhere', path: `${place[0].path}/${name}` }],
      ]),
    );
  }
  return entries;
};

const projectAt = (random, project) => {
  if (random.chance(0.1)) {
    return [];
  }
  const entries = [{ path: project }, { path: `${project}/own` }];
  entries.push(...skillAt(random, `${project}/own/gamma`, 'gamma'));
  for (const tool of random.someOf(['.claude', '.agents'], 0.7)) {
    const directory = `${project}/${tool}/skills`;
    entries.push({ path: `${project}/${tool}` });
    const place = random.weighted([
      // Not one that nobody may read: Bun says so only once its entries are asked for, and the reference then reads none.
      [10, [{ path: directory }]],
      [1, [{ path: directory, text: 'a file' }]],
      [1, [{ link: '<root>/elsewhere', path: directory }]],
      [1, [{ link: '../own', path: directory }]],
      [1, [{ link: 'skills', path: directory }]],
    ]);
    entries.push(...place);
    if (place[0].link !== undefined || place[0].text !== undefined) {
      continue;
    }
    for (const name of [...skillNames, ...random.someOf(otherNames, 0.05)]) {
      entries.push(
        ...random.weighted([
          [4, () => skillAt(random, `${directory}/${name}`, name)],
          [2, () => standIn(random, `${directory}/${name}`, name, directory.split('/').length)],
          [1, () => [{ link: '../../own/gamma', path: `${directory}/${name}` }]],
          [4, () => []],
        ])(),
      );
    }
  }
  return entries;
};

const thresholdFrom = (random) => {
  const warn = random.oneOf([1, 5, 40.5, 1000]);
  return { high: warn * random.oneOf([0.5, 2, 10]), warn };
};

export const treeFrom = (random) => {
  const settings = {};
  const entries = [{ path: 'home' }, { path: 'elsewhere' }, { path: 'elsewhere/SKILL.md', text: 'Elsewhere\n' }];
  if (random.chance(0.95)) {
    settings.sourceRepoPath = random.weighted([
      [10, '<root>/library'],
      [1, '<root>/home/../library/'],
      [1, '<root>/by-link'],
      [1, '<root>/none'],
    ]);
    entries.push({ link: 'library', path: 'by-link' });
  }
  entries.push(...libraryFrom(random));
  if (random.chance(0.7)) {
    settings.targets = {};
    for (const id of random.someOf(['zulu', 'claude-code', 'my-own-2'], 0.7)) {
      settings.targets[id] = {
        enabled: random.chance(0.8),
        kind: random.oneOf(['standard-interop', 'native', 'custom']),
        path: random.chance(0.05) ? '<root>/elsewhere/SKILL.md/below-a-file' : `<root>/targets/${id}`,
        scope: random.oneOf(['system', 'project']),
      };
    }
    entries.push({ path: 'targets' });
    for (const id of Object.keys(settings.targets)) {
      entries.push(...targetAt(random, `targets/${id}`));
    }
  } else {
    entries.push({ path: 'home/.claude' }, ...targetAt(random, 'home/.claude/skills'));
    entries.push({ path: 'home/.cursor' }, ...targetAt(random, 'home/.cursor/skills'));
  }
  if (random.chance(0.3)) {
    settings.tokenThresholds = {
      referenceFile: thresholdFrom(random),
      skillMd: thresholdFrom(random),
      totalSkill: thresholdFrom(random),
    };
  }
  const projects = ['one', 'two'].map((name) => `projects/${name}`);
  entries.push({ path: 'projects' });
  for (const project of projects) {
    entries.push(...projectAt(random, project));
  }
  if (random.chance(0.7)) {
    settings.projectPaths = ['<root>/projects/one', '<root>/projects/../projects/two/', '<root>/projects/one/.'];
  }
  const operationFrom = () =>
    random.weighted([
      [3, { name: 'snapshot' }],
      [2, { name: 'preview' }],
      [2, { name: 'inventories' }],
      [3, { name: 'markdown', skill: random.oneOf(skillNames) }],
      [
        4,
        {
          directory: random.oneOf(['claude-project', 'agents-project']),
          name: 'projectMarkdown',
          project: `<root>/projects/${random.weighted([
            [6, 'one'],
            [6, 'two'],
            [1, 'three'],
          ])}`,
          skill: random.oneOf(skillNames),
        },
      ],
    ]);
  return {
    entries,
    operations: [...Array.from({ length: 4 }, operationFrom), { name: 'snapshot' }, { name: 'inventories' }],
    projects: random.someOf(['<root>/projects/two', '<root>/projects/three'], 0.7),
    settings,
  };
};

/** One change after another, including the ones that have to leave the disk alone. */
export const changingTrees = () => {
  const target = (path, enabled = true) => ({ enabled, kind: 'custom', path: `<root>/${path}`, scope: 'system' });
  const targets = { first: target('one'), second: target('two'), new: target('new/deep'), off: target('off', false) };
  const tree = (entries, operations, settings = { sourceRepoPath: '<root>/library', targets }) => ({
    entries: [{ path: 'home' }, ...entries],
    operations,
    projects: [],
    settings,
  });
  const toggle = (skill, enabled) => ({ name: 'toggle', skill, enabled });
  const reconcile = (skill) => ({ name: 'reconcile', skill });
  const all = { name: 'all' };
  const create = (id) => ({ name: 'create', id });
  const write = (skill, base, content, times = 1) => ({ name: 'write', skill, base: sha256(base), content, times });
  const tracker = 'library/.skill-tracker';
  const state = (text) => [{ path: tracker }, { path: `${tracker}/state.json`, text }];
  const alpha = 'library/skills/alpha';
  const text = '---\nname: alpha\ndescription: A skill\n---\nOld\n';
  const next = '\ufeffChanged — 短い\n';
  const skill = [{ path: alpha }, { path: `${alpha}/SKILL.md`, mode: 0o640, text }];
  const library = [...skill, { path: 'one' }];
  const valid = { skillEnabledByName: { gone: false }, skillOriginByName: { alpha: 'here', beta: 3 }, version: 1 };
  return [
    tree(
      [
        ...library,
        ...state(JSON.stringify({ ...valid, note: 'unknown' })),
        { path: 'library/skills/beta' },
        { path: 'library/skills/beta/SKILL.md', text: 'No description' },
        { path: 'library/skills/invalid' },
        { path: 'library/skills/invalid/SKILL.md', text },
        { path: 'two' },
        { path: 'two/alpha', link: '../library' },
        { path: 'two/beta', link: 'gone' },
        { path: 'one/beta', text: 'Mine' },
        { path: 'one/invalid', link: '../library/skills/invalid' },
        { path: 'off' },
      ],
      [
        all,
        all,
        toggle('alpha', false),
        toggle('alpha', true),
        reconcile('alpha'),
        toggle('beta', false),
        reconcile('invalid'),
        toggle('invalid', false),
        toggle('absent', true),
        create('new'),
        create('new'),
        create('unknown'),
        all,
      ],
    ),
    tree(
      [
        ...skill,
        { path: 'also', same: `${alpha}/SKILL.md` },
        { path: 'library/skills/link' },
        { path: 'library/skills/link/SKILL.md', link: '../alpha/SKILL.md' },
        { path: 'library/skills/long' },
        { path: 'library/skills/long/SKILL.md', text: 'x', times: 262_145 },
      ],
      [
        write('alpha', text, next),
        write('alpha', text, 'stale'),
        write('alpha', next, next),
        write('link', next, 'no'),
        write('missing', '', 'no'),
        write('long', '', 'no'),
        write('alpha', next, 'é', 131_073),
        write('alpha', next, 'x', 262_144),
      ],
      { sourceRepoPath: '<root>/library', targets: {} },
    ),
    tree(library, [toggle('alpha', false), toggle('alpha', true), all]),
    tree([...library, ...state('{')], [toggle('alpha', false), all]),
    tree([...library, { path: tracker, link: '../one' }], [toggle('alpha', false), all]),
    tree([...library, { path: tracker }, { path: `${tracker}/state.json`, link: '../../also' }], [all]),
    tree([], [all, reconcile('alpha'), toggle('alpha', true), write('alpha', '', '')], {}),
    tree(
      [
        ...skill,
        { path: 'settings' },
        { path: 'home/.config', link: '../settings' },
        { path: 'tools/existing' },
        { path: 'home/.claude', link: '../tools' },
      ],
      [reconcile('alpha'), toggle('alpha', false), create('new'), create('new'), create('direct')],
      {
        sourceRepoPath: '<root>/library',
        targets: {
          tool: target('home/.claude/existing'),
          new: target('home/.claude/existing/new/deep', false),
          direct: target('home/.claude/direct', false),
        },
      },
    ),
    tree(
      [
        ...library,
        { path: 'alias', link: 'one' },
        { path: 'file', text: 'Keep me' },
      ],
      [all, create('alias'), create('below'), create('file')],
      {
        sourceRepoPath: '<root>/library',
        targets: { alias: target('alias'), below: target('file/deep'), file: target('file') },
      },
    ),
    tree(
      [
        ...library,
        { path: 'home/.config' },
        { path: 'home/.config/ai-usage', link: '../../settings' },
        { path: 'settings/skills-projection-locks', mode: 0o755 },
      ],
      [all, toggle('alpha', false)],
      { sourceRepoPath: '<root>/library', targets: { tool: target('one') } },
    ),
    tree(
      [
        ...library,
        { path: 'home/.config/ai-usage' },
        { path: 'home/.config/ai-usage/skills-projection-locks', link: '../../../elsewhere' },
        { path: 'elsewhere' },
      ],
      [all, create('tool')],
      { sourceRepoPath: '<root>/library', targets: { tool: target('one') } },
    ),
  ];
};
