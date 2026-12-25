/** Histories of Codex in which one rule more or less changes what is known of the Skills, for `make-codex-sessions.js`. */
import { HEADING } from './codex-skills.js';

const ALPHA = '/opt/skills/alpha/SKILL.md';
const BETA = '/opt/skills/beta/SKILL.md';
/** What is read, and by which command. */
const COMMANDS = [
  `cat ${ALPHA}`,
  `cat ${ALPHA} ~/.codex/skills/.system/beta/SKILL.md ../x/skills/a:b/SKILL.md`,
  `cat ${ALPHA} /opt/other/skills/alpha/SKILL.md`,
  `cat skills/alpha/SKILL.md .../skills/alpha/SKILL.md /opt/é/skills/alpha/SKILL.md ${ALPHA}.bak`,
  '/usr/bin/cat /skills/x.y_z-1/SKILL.md',
  `LC_ALL=C _b2=3 cat ${ALPHA}`,
  `2b=3 cat ${ALPHA}`,
  `A= mv ${ALPHA} /tmp`,
  `mv ${ALPHA} /tmp`,
  `env cat ${ALPHA}`,
  `cat "${ALPHA}"`,
  `cat '${ALPHA}'`,
  `cat \`${ALPHA}\``,
  `cat "${ALPHA}`,
  'cat /opt/ski"lls/al"pha/SKILL.md',
  'cat /opt/skills/al\\pha/SKILL.md',
  "cat '/opt/skills/al\\pha/SKILL.md'",
  'cat "/opt/skills/al\\pha/SKILL.md"',
  `cat ${ALPHA}\\`,
  `ls; cat ${ALPHA}`,
  `ls && cat ${ALPHA}`,
  `ls & cat ${ALPHA}`,
  `ls | cat ${ALPHA}`,
  `ls || cat ${ALPHA}`,
  `ls\ncat ${ALPHA}`,
  `ls\\\ncat ${ALPHA}`,
  `ls;;cat ${ALPHA}`,
  `cat\t${ALPHA}\r`,
  `cat\u00a0${ALPHA}`,
  `cat notes > ${ALPHA}`,
  `cat notes >> ${ALPHA}`,
  `cat notes 2> ${ALPHA}`,
  `cat notes &> ${ALPHA}`,
  `cat notes >| ${ALPHA}`,
  `cat notes >& ${ALPHA}`,
  `cat < ${ALPHA}`,
  `cat << ${ALPHA}`,
  `cat <<< ${ALPHA}`,
  `cat <> ${ALPHA}`,
  `cat ${ALPHA} 2>&1 > notes`,
  `cat 2>notes ${ALPHA}`,
  `sed 2>notes ${ALPHA}`,
  `sed "2">notes ${ALPHA}`,
  `# cat ${ALPHA}`,
  `cat notes # ${ALPHA}`,
  `cat notes#x ${ALPHA}`,
  `cat notes;# x\ncat ${ALPHA}`,
  `sed -n 1,200p ${ALPHA}`,
  `sed -n -e 1,200p ${ALPHA}`,
  `sed -ne 1,200p ${ALPHA}`,
  `sed -e1p ${ALPHA}`,
  `sed --expression=1p ${ALPHA}`,
  `sed --expression 1p ${ALPHA}`,
  `sed ${ALPHA}`,
  `sed -i s/a/b/ ${ALPHA}`,
  `sed -ni s/a/b/ ${ALPHA}`,
  `sed -i.bak s/a/b/ ${ALPHA}`,
  `sed --in-place s/a/b/ ${ALPHA}`,
  `sed "-i" s/a/b/ ${ALPHA}`,
  `sed s/a/b/ -- ${ALPHA}`,
  `rg ${ALPHA} notes`,
  `rg needle ${ALPHA}`,
  `rg -n needle ${ALPHA}`,
  `rg -A 3 needle ${ALPHA}`,
  `rg -A3 needle ${ALPHA}`,
  `rg -nA 3 needle ${ALPHA}`,
  `rg --unknown needle ${ALPHA}`,
  `rg --line-number=1 needle ${ALPHA}`,
  `grep -f patterns ${ALPHA}`,
  `grep -e needle ${ALPHA}`,
  `awk -F : '{ print }' ${ALPHA}`,
  `head -n 5 ${ALPHA}`,
  `head -5 ${ALPHA}`,
  `head -n ${ALPHA}`,
  `tail --lines 5 ${ALPHA}`,
  `tail --lines=5 ${ALPHA}`,
  `cat - ${ALPHA}`,
  `cat -n ${ALPHA}`,
  `cat -Z ${ALPHA}`,
  `rg - ${ALPHA}`,
  `A=1 rg ${ALPHA}`,
  `grep -i needle ${ALPHA}`,
  `sed -eip ${ALPHA}`,
];
/** The long flags of each command that reads files. */
const LONG_FLAGS = {
  cat: 'show-all number-nonblank show-ends number squeeze-blank show-tabs show-nonprinting',
  head: 'quiet silent verbose zero-terminated lines bytes',
  tail: 'quiet silent verbose zero-terminated follow retry lines bytes sleep-interval pid max-unchanged-stats',
  nl: 'no-renumber body-numbering section-delimiter footer-numbering header-numbering line-increment join-blank-lines number-format number-separator starting-line-number number-width',
  wc: 'bytes chars lines max-line-length words files0-from',
  less: 'quit-at-eof RAW-CONTROL-CHARS chop-long-lines tabs prompt',
  more: '',
  view: '',
  bat: 'plain number show-all no-config force-colorization list-themes language style theme paging color decorations line-range wrap tabs italic-text map-syntax pager terminal-width',
  sed: 'quiet silent regexp-extended separate unbuffered null-data debug posix sandbox expression file line-length',
  grep: 'extended-regexp fixed-strings basic-regexp perl-regexp text byte-offset count with-filename no-filename ignore-case files-without-match files-with-matches line-number only-matching quiet silent recursive dereference-recursive no-messages invert-match word-regexp line-regexp null null-data initial-tab line-buffered no-ignore-case after-context before-context context devices directories exclude exclude-dir exclude-from file include max-count regexp binary-files color colour label group-separator',
  rg: 'fixed-strings follow pcre2 smart-case multiline count count-matches hidden ignore-case files-with-matches files-without-match line-number no-line-number only-matching no-filename with-filename quiet case-sensitive unrestricted invert-match word-regexp line-regexp null json files no-ignore no-heading heading vimgrep text search-zip trim stats debug no-config one-file-system crlf column block-buffered line-buffered after-context before-context context dfa-size-limit encoding engine file glob iglob ignore-file max-columns max-count max-depth max-filesize regex-size-limit regexp replace sort sortr threads type type-add type-not colors color colour context-separator field-context-separator field-match-separator path-separator pre binary-files',
  awk: 'posix traditional lint assign field-separator file source exec',
};
const LETTERS = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const TAKES_PATTERN = new Set(['awk', 'grep', 'rg', 'sed']);
/** Which of the files behind a flag are read says whether the flag is known, takes a value and brings a pattern. */
const withFlags = (verb) => {
  const flags = [
    ...LETTERS.map((letter) => `-${letter}`),
    ...LONG_FLAGS[verb]
      .split(' ')
      .filter(Boolean)
      .map((name) => `--${name}`),
  ];
  const files = TAKES_PATTERN.has(verb) ? [1, 2, 3] : [1, 2];
  const commands = flags.map((flag) =>
    [verb, flag, ...files.map((file) => `/skills/x${flag}${file}/SKILL.md`)].join(' '),
  );
  return run(`flags-${verb}`, commands.join('\n'));
};
const RUN = `cat ${ALPHA}`;
/** The same for pieces of JavaScript. */
const SNIPPETS = [
  RUN,
  `await tools.exec_command({ cmd: "${RUN}" })`,
  `exec_command({cmd:'${RUN}'});exec_command({"cmd":"cat ${BETA}"})`,
  `exec_command({ 'command' : \`${RUN}\` })`,
  `exec_command({ cmd: "ls", command: "${RUN}" })`,
  `exec_command({ command: "${RUN}", cmd: 5 })`,
  `exec_command({ xcmd: "${RUN}" })`,
  `exec_command({ $cmd: "${RUN}" })`,
  `exec_command({ cmd2: "${RUN}" })`,
  `exec_command({ note: "cmd: 'ls'", cmd: "${RUN}" })`,
  `exec_command({ note: 'it\\'s cmd: "ls"', cmd: "${RUN}" })`,
  `exec_command({ note: "cmd", cmd: "${RUN}" })`,
  `exec_command({ cmd\r: "${RUN}" })`,
  `exec_command({ cmd\n:\t"${RUN}" })`,
  `exec_command({ cmd: value, command: "${RUN}" })`,
  `exec_command({ cmd: "ls\\n${RUN}" })`,
  `exec_command({ cmd: "ls\\r\\n${RUN}\\t-n" })`,
  `exec_command({ cmd: "cat \\"${ALPHA}\\"" })`,
  `my_exec_command({ cmd: "${RUN}" })`,
  `$exec_command({ cmd: "${RUN}" })`,
  `éexec_command({ cmd: "${RUN}" })`,
  `exec_command ({ cmd: "${RUN}" })`,
  `"exec_command({ cmd: '${RUN}' })"`,
  `const cmd = "${RUN}"; exec_command({ workdir: "/x" })`,
  `exec_command({ cmd: "${RUN}" }`,
  `exec_command({ cmd: "${RUN}" ]) exec_command({ cmd: "cat ${BETA}" })`,
  `exec_command({ cmd: "${RUN}", more: [(")"), { a: 1 }] })`,
  `exec_command(wrap(exec_command({ cmd: "${RUN}" })), { cmd: "cat ${BETA}" })`,
  `exec_command([exec_command({ cmd: "${RUN}" })`,
  `exec_command([exec_command({ cmd: "${RUN}" }) }`,
  `(] exec_command({ cmd: "${RUN}" })`,
  `[ exec_command({ cmd: "${RUN}" }) )`,
  `/* exec_command({ cmd: "${RUN}" }) */`,
  `// exec_command({ cmd: "${RUN}" })\nexec_command({ cmd: "cat ${BETA}" })`,
  `exec_command({ /* cmd: "ls", */ cmd: "${RUN}" })`,
  `exec_command({ note: "/*", cmd: "${RUN}" })`,
  `exec_command({ cmd: "${RUN}" }) /* never ends`,
  `exec_command({ url: "http://x", cmd: "${RUN}" })`,
  `exec_command({ a: 4 / 2, cmd: "${RUN}" })`,
  `exec_command({ cmd: "${RUN}" }) + "never ends`,
  `/* exec_command({ cmd: "${RUN}" })`,
  `exec_command({ cmd: exec_command({ cmd: "${RUN}" }) })`,
  `exec_command({ "note": "${RUN}", "cmd": "ls" })`,
  `const a = "never ends; exec_command({ cmd: '${RUN}' })`,
];

const LISTS = {
  plain: `Before.\n${HEADING}\n- alpha: One. (file: ${ALPHA})\n- tools:beta: Two. (file: ${BETA})
### How to use\n- omega: After the list. (file: /opt/skills/omega/SKILL.md)`,
  blanks: `${HEADING}\n \t- alpha\t: \tOne. (file:\t ${ALPHA} )\t \n-beta: No blank. (file: /x)\n- gamma:No blank. (file: /x)`,
  places: `${HEADING}\n- a: (path: /p/a/SKILL.md)\n- b: (file: /p/b)\n- c: None.\n- d: (file: /one) (file: /two/SKILL.md)
- e: (file: /x) more\n- f: (file: )\n- g: (File: /x)\n- h: (file: SKILL.md)\n- i: (file: /SKILL.md)
- j: (file: /${'p'.repeat(4095)})\n- k: (file: /${'p'.repeat(4096)})`,
  names: `${HEADING}\n- a:b:c: Three. (file: /x)\n- a::b: None. (file: /x)\n- _a: None. (file: /x)\n- é: None. (file: /x)
- a: One. (file: /1)\n- a: Two. (file: /2)\n- ${'n'.repeat(513)}: Too long.\n- ${'n'.repeat(512)}: Long.`,
  carriage: `${HEADING}\r\n- a: One. (file: /x)\r\n- b: Two. (file: /x)\n- c: Th\u2028ree. (file: /x)`,
  headings: `${HEADING}\n#more\n####### x\n- a: One. (file: /x)\n###### x\n- b: Two. (file: /x)`,
  tabbed: `${HEADING}\n- a: One. (file: /x)\n##\tMore\n- b: Two. (file: /x)`,
  calls: `${HEADING}\n- alpha: One. (file: ${ALPHA})\n- exec:two:alpha: Two. (file: ${BETA})`,
  ambiguous: `${HEADING}\n- one:alpha: (file: ${ALPHA})\n- two:alpha: (file: ${ALPHA})\n- tools:beta: (file: ${BETA})`,
};
const EMPTY = `${HEADING}\n\n### How to use\n- omega: After the list.`;

const call = (id, input, more = {}) => [
  'response_item',
  { type: 'custom_tool_call', name: 'exec', call_id: id, input, ...more },
];
const run = (id, cmd, more) => call(id, JSON.stringify({ cmd }), more);
const local = (more) => ['response_item', { type: 'local_shell_call', origin: { type: 'function_call' }, ...more }];
const list = (content) => ['response_item', { type: 'message', role: 'developer', content }];
const action = { type: 'exec', command: ['cat', ALPHA] };

const SHAPES = [
  call('arguments', undefined, { type: 'function_call', arguments: JSON.stringify({ cmd: RUN }) }),
  call('both', JSON.stringify({ cmd: 'ls' }), { arguments: JSON.stringify({ cmd: RUN }) }),
  call('no-text', { cmd: RUN }),
  call('command', JSON.stringify({ command: RUN })),
  call('cmd-first', JSON.stringify({ command: RUN, cmd: 'ls' })),
  call('cmd-is-none', JSON.stringify({ command: RUN, cmd: null })),
  call('words', JSON.stringify({ command: ['cat', ALPHA] })),
  call('one-word', JSON.stringify({ command: [RUN] })),
  call('no-words', JSON.stringify({ command: [] })),
  call('odd-words', JSON.stringify({ command: ['cat', ALPHA, 5] })),
  call('separator', JSON.stringify({ command: ['ls', ';', 'cat', ALPHA] })),
  call('a-list', JSON.stringify([RUN])),
  call('escaped', '{"cmd":"cat /opt/skills/alpha/SKILL\\u002emd"}'),
  run('patch', RUN, { name: 'apply_patch' }),
  run('shell', RUN, { name: 'shell' }),
  run('local-shell', RUN, { name: 'local_shell' }),
  run('exec-command', RUN, { name: 'exec_command' }),
  ['response_item', { type: 'local_shell_call', call_id: 'does not begin like a call', action }],
  local({ call_id: 'action', action }),
  local({ id: 'only-id', action }),
  local({ call_id: 5, action }),
  local({ call_id: ' ', id: ' x ', action }),
  local({ action: { command: ['ls'] } }),
  local({ action }),
  ['event_msg', { type: 'custom_tool_call', name: 'exec', call_id: 'event', input: JSON.stringify({ cmd: RUN }) }],
  run('twice', RUN),
  run('twice', RUN),
  run('twice', `${RUN} ${BETA}`),
  // With the rest of the key, as long as one may be, and one more.
  run('k'.repeat(4085), RUN),
  run('k'.repeat(4086), RUN),
  run('long-path', `cat /${'p'.repeat(4087)}/skills/a/SKILL.md /${'p'.repeat(4088)}/skills/a2/SKILL.md`),
  // A name that is too long is told once, however often the command reads it.
  run('long-name', `cat ${[512, 513, 513].map((length) => `/opt/skills/${'n'.repeat(length)}/SKILL.md`).join(' ')}`),
];

const DATE = /"timestamp":"[^"]*"/;
/** The first record of a file, which names the Session, keeps its date and its end. */
const inOthers = ({ text, ...file }, change) => {
  const [first, ...others] = text.split('\n');
  return { ...file, text: [first, ...others.map(change)].join('\n') };
};

export const fixedSkillFiles = (fixedFile) => {
  const both = [run('one', `${RUN} ${BETA}`), list(LISTS.plain), run('two', RUN)];
  const parts = [
    { type: 'input_text', text: 'Before.' },
    { text: `${HEADING}\n- a: (file: /x)` },
    null,
    { text: '- b: (file: /x)' },
  ];
  const old = fixedFile('of-2025', both);
  return [
    fixedFile(
      'commands',
      COMMANDS.map((command, index) => run(`command-${index}`, command)),
    ),
    fixedFile(
      'snippets',
      SNIPPETS.map((snippet, index) => call(`snippet-${index}`, snippet)),
    ),
    fixedFile('shapes', SHAPES),
    fixedFile('flags', Object.keys(LONG_FLAGS).map(withFlags)),
    ...Object.entries(LISTS).map(([name, content]) =>
      fixedFile(`list-${name}`, [list(content), run('one', RUN), run('two', `cat ${BETA}`)]),
    ),
    fixedFile('list-parts', [list(parts)]),
    fixedFile('list-later', [list(EMPTY), list('Else.'), run('one', RUN), list(LISTS.plain), list(LISTS.places)]),
    fixedFile('list-of-user', [['response_item', { type: 'message', role: 'user', content: LISTS.plain }]]),
    inOthers(fixedFile('undated', both), (line) => line.replace(DATE, '"timestamp":"never"')),
    inOthers(fixedFile('unreadable', both), (line) => line.slice(0, -1)),
    fixedFile('', both, {}, 'without-id'),
    fixedFile('no-place', both, { cwd: undefined }),
    fixedFile('blank-place', both, { cwd: ' ' }),
    fixedFile('long-place', both, { cwd: `/${'d'.repeat(4096)}` }),
    fixedFile('i'.repeat(513), both, {}, 'long-id'),
    { ...old, text: old.text.replaceAll('2026-08-', '2025-08-') },
    // One file tells the same as the other one, and more. A Skill has the name that a command is known by.
    fixedFile('two-files', [run('one', RUN)], {}, 'a'),
    fixedFile('two-files', [run('one', `cat /opt/other${ALPHA}`), run('two', RUN), list(LISTS.calls)], {}, 'b'),
  ];
};

const numbers = (count) => Array.from({ length: count }, (_, index) => index);
const readingMany = (count, first = 0) =>
  `cat ${numbers(count)
    .map((index) => `/skills/s${first + index}/SKILL.md`)
    .join(' ')}`;
const listOfMany = (count) =>
  `${HEADING}\n${numbers(count)
    .map((index) => `- s${index}: (file: /s${index})`)
    .join('\n')}`;

/** As many as are read of one file, and more. Too long to be kept. */
export const largeSkillFiles = (fixedFile) => [
  ...[4096, 4097].flatMap((count) => [
    fixedFile(
      `${count}-calls`,
      numbers(count).map((index) => run(`call-${index}`, RUN)),
    ),
    fixedFile(`${count}-in-one-call`, [run('one', readingMany(count)), run('two', RUN)]),
    fixedFile(`${count}-in-two-calls`, [run('one', readingMany(count - 96)), run('two', readingMany(96, 9000))]),
    fixedFile(`${count}-twice-in-one-call`, [run('one', `${readingMany(count)} ${readingMany(count).slice(4)}`)]),
    fixedFile(`${count}-offered`, [list(listOfMany(count))]),
    fixedFile(`${count}-offered-and-again`, [list(`${listOfMany(count)}\n- s1: (file: /again)`)]),
    fixedFile(`${count}-offered-one-too-long`, [
      list(`${HEADING}\n- ${'n'.repeat(513)}: Too long.${listOfMany(count - 1).slice(HEADING.length)}`),
    ]),
  ]),
  fixedFile('5000-in-one-call', [run('one', readingMany(5000))]),
  fixedFile('5000-offered', [list(listOfMany(5000))]),
];
