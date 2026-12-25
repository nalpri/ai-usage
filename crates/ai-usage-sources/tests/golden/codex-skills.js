/** What a history of Codex can say of Skills, for `make-codex-sessions.js`. */

const DOCUMENTS = [
  '~/.codex/skills/alpha/SKILL.md',
  '/home/person/.codex/skills/.system/beta/SKILL.md',
  './skills/gamma-2/SKILL.md',
  '../work/skills/tools:delta/SKILL.md',
  '/skills/epsilon/SKILL.md',
  '/opt/plugins/tools/skills/delta/SKILL.md',
  '/opt/skills/skills/zeta/SKILL.md',
  '/opt/skills/alpha/nested/SKILL.md',
  '/opt/skills/a:b:c/SKILL.md',
  // None of these is one.
  'skills/alpha/SKILL.md',
  '/opt/with blank/skills/alpha/SKILL.md',
  '/opt/skills/-alpha/SKILL.md',
  '/opt/skills/alpha/SKILL.md.bak',
  '/opt/skills/é/SKILL.md',
  '/opt/é/skills/alpha/SKILL.md',
  '/opt/skills//SKILL.md',
  '/opt/skills/a::b/SKILL.md',
  '.../skills/alpha/SKILL.md',
];
const NAMES = [
  'alpha',
  'beta',
  'tools:delta',
  'delta',
  'epsilon',
  'a:b:c',
  'x.y_z-1',
  '-odd',
  'with blank',
  'é',
  'a:',
  '',
];
const VERBS = [
  ...[
    'cat',
    'cat',
    'cat',
    'sed',
    'sed',
    'head',
    'tail',
    'rg',
    'grep',
    'awk',
    'bat',
    'less',
    'more',
    'nl',
    'view',
    'wc',
  ],
  ...[
    '/usr/bin/cat',
    'LC_ALL=C cat',
    'A=1 B=2 sed',
    '1A=1 cat',
    'rm',
    'cp',
    'echo',
    'env cat',
    "'cat'",
    'ca"t"',
    'c\\at',
  ],
];
const ARGUMENTS = [
  ...[
    '-n',
    '-n',
    "'1,200p'",
    '-e',
    '-f',
    '-i',
    '-in',
    '-i.bak',
    '-A',
    '-C2',
    '-nA',
    '3',
    '-5',
    '-c',
    '-q',
    '-v',
    '-u',
    '-w',
  ],
  ...['--', '-', '--lines=5', '--lines', '--color=never', '--color', '--context', '--in-place', '--unknown', '--file'],
  ...[
    '--regexp=x',
    '--expression',
    '--glob',
    '-g',
    '--line-number',
    '--bytes',
    '--number',
    '--field-separator',
    '-F',
    '-E',
  ],
  ...['needle', '"two words"', 'notes.md', '$HOME', "''", '\\', '\\ ', '#', 'a#b', '{', '~'],
];
const OPERATORS = [
  ...[' | ', '|', ' && ', '&&', ' || ', '; ', ';', '\n', ' & ', '&', ';;'],
  ...[
    ' > ',
    '>',
    ' >> ',
    ' 2> ',
    ' 2>',
    ' 2>&1 ',
    ' &> ',
    ' &>> ',
    ' >| ',
    ' >& ',
    ' < ',
    '<',
    ' << ',
    ' <<< ',
    ' <> ',
    ' 12>x ',
  ],
];
const PIECES = [
  ...['exec_command(', 'exec_command(', 'my_exec_command(', '$exec_command(', 'tools.exec_command(', 'exec_command ('],
  ...[
    '{',
    '}',
    '(',
    ')',
    '[',
    ']',
    ',',
    ':',
    ' ',
    '\n',
    '\t',
    '\r',
    ';',
    '/',
    '/*',
    '*/',
    '//',
    '"',
    "'",
    '`',
    '\\',
    'é',
  ],
  ...[
    'cmd:',
    'cmd :',
    '"cmd":',
    "'cmd' : ",
    'command:',
    '"command":',
    'xcmd:',
    'cmd',
    'cmd2:',
    'workdir:',
    'await ',
    'x',
  ],
];
const DESCRIPTIONS = [
  'Does it.',
  'Use when x:y (or z).',
  '',
  'A (file: note) in it',
  'é 🖥',
  'cut\rhere',
  'cut\u2028here',
];
export const HEADING = '### Available skills';

export const skillWords = ({ below, chance, maybe, pick, several }) => {
  const quoted = (word) => {
    const quote = pick(['"', "'", '`']);
    return `${quote}${word}${chance(0.95) ? quote : ''}`;
  };
  const argument = () => {
    const word = chance(0.5) ? pick(DOCUMENTS) : pick(ARGUMENTS);
    const draw = below(12);
    if (draw === 0) {
      return quoted(word);
    }
    if (draw === 1) {
      const at = below(word.length);
      return `${word.slice(0, at)}${pick(['\\', '""', "'", '"', ' ', '\\\n'])}${word.slice(at)}`;
    }
    return word;
  };
  const command = () => {
    const parts = [pick(VERBS), ...several(4, argument)];
    let text = parts.join(pick([' ', ' ', ' ', '  ', '\t', ' \r']));
    while (chance(0.35)) {
      text += pick(OPERATORS) + (chance(0.6) ? [pick(VERBS), ...several(3, argument)].join(' ') : argument());
    }
    return chance(0.03) ? ` # ${text}` : text;
  };
  const words = () => [pick(VERBS), ...several(4, argument), ...(chance(0.1) ? [pick([5, null, ['x']])] : [])];

  const literal = (text) =>
    pick([JSON.stringify, JSON.stringify, (value) => `'${value}'`, (value) => `\`${value}\``])(text);
  const snippetCall = () => {
    const decoy = maybe(0.3, () =>
      pick([
        `note: 'cmd: "cat x"', `,
        `/* cmd: ${literal(command())} */`,
        `// cmd: "ls"\n`,
        '"cmd", ',
        'nested: { cmd: 1 }, ',
      ]),
    );
    const name = pick(['cmd', 'cmd', '"cmd"', "'cmd'", 'command', 'cmd ', 'workdir']);
    const value = chance(0.95) ? literal(command()) : pick(['5', 'text', 'null']);
    return `await tools.exec_command({ ${decoy ?? ''}${name}: ${value}${chance(0.3) ? ', workdir: "/x"' : ''} })`;
  };
  const snippet = () => {
    if (chance(0.6)) {
      return [snippetCall(), ...several(2, snippetCall)].join(pick([';\n', ', ', ' + ', ' /* ( */ ']));
    }
    return Array.from({ length: 2 + below(14) }, () =>
      pick([() => pick(PIECES), () => literal(command()), snippetCall])(),
    ).join('');
  };
  const input = () =>
    pick([
      () => JSON.stringify({ cmd: command() }),
      () => JSON.stringify({ cmd: command(), workdir: '/x' }),
      () => JSON.stringify({ command: command() }),
      () => JSON.stringify({ command: words() }),
      () => JSON.stringify({ cmd: pick([5, null]), command: pick([command(), words()]) }),
      () => JSON.stringify([command()]),
      () => ` ${JSON.stringify({ cmd: command() })}\n`,
      snippet,
      snippet,
      snippet,
      command,
      () => ({ cmd: command() }),
    ])();

  /** The members of a tool call, without its id. */
  const call = () => {
    const isLocal = chance(0.1);
    return {
      type: isLocal ? 'local_shell_call' : pick(['function_call', 'custom_tool_call', 'custom_tool_call']),
      // Only a record that begins like another call is looked at.
      ...(isLocal ? { origin: { type: 'function_call' } } : {}),
      ...maybe(0.95, () => ({ name: pick(['exec', 'exec', 'exec_command', 'shell', 'local_shell', 'apply_patch']) })),
      ...(isLocal && chance(0.8)
        ? { action: { type: 'exec', command: chance(0.9) ? words() : command() } }
        : { [chance(0.5) ? 'arguments' : 'input']: input(), ...maybe(0.05, () => ({ input: input() })) }),
    };
  };

  const line = () => {
    const name = pick(NAMES);
    const document = chance(0.7) ? pick(DOCUMENTS) : `/opt/skills/${name}/SKILL.md`;
    const place = pick([
      `(file: ${document})`,
      `(file: ${document})`,
      `(path:${document}) `,
      `(file: ${document}) (path: /opt/other)`,
      `(file: ${document}) and more`,
      '(file: )',
      chance(0.1) ? `(file: ${'x'.repeat(5000)}/SKILL.md)` : '(path: x)',
      '',
    ]);
    return `${pick(['- ', '- ', '- ', '  -  ', '* ', '-'])}${name}${pick([': ', ': ', ' : ', ':', ':\t'])}${pick(DESCRIPTIONS)} ${place}`;
  };
  /** The content of a message with the list. */
  const list = () => {
    const lines = Array.from({ length: below(12) }, () =>
      chance(0.05) ? pick(['## More', '#more', '#######  x', '']) : line(),
    );
    const text = `<skills>\n${chance(0.95) ? HEADING : '## Skills'}\n${lines.join(chance(0.05) ? '\r\n' : '\n')}\n### How to use\n- omega: No Skill. (file: /x)`;
    const at = below(text.length);
    return pick([
      text,
      [{ type: 'input_text', text }],
      [{ type: 'input_text', text: 'Before.' }, { type: 'input_text', text }, { type: 'image' }, null],
      [
        { type: 'input_text', text: text.slice(0, at) },
        { type: 'input_text', text: text.slice(at) },
      ],
      { text },
    ]);
  };
  return { call, list };
};
