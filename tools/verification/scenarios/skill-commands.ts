/** What a model writes to run commands, and the Skills whose documents the application takes these to read. */

interface Written {
  /** In the order of the alphabet. Every other Skill that `text` names is not taken for read. */
  readonly reads: readonly string[];
  readonly text: string;
}

const documentOf = (skill: string): string => `/opt/skills/${skill}/SKILL.md`;

export const SHELL_COMMANDS: readonly Written[] = [
  {
    // Each command of a text is one, whatever is between them.
    reads: ['beside', 'either', 'line', 'next', 'pipe'],
    text: [
      'set -e',
      `LC_ALL=C /usr/bin/sed -n '1,200p' \\`,
      `  ${documentOf('line')} 2>/dev/null`,
      'tail -n 5 ./skills/next/SKILL.md || nl ../skills/either/SKILL.md',
      `ls | cat ${documentOf('pipe')}`,
      `sleep 1 & cat ${documentOf('beside')}`,
    ].join('\n'),
  },
  {
    // A flag can bring the pattern, or have its value in the same word. Then the next word is a file.
    reads: ['glued', 'long-flag', 'pattern', 'search'],
    text: [
      `rg review ${documentOf('search')}`,
      `rg -e review ${documentOf('pattern')}`,
      `grep -ereview ${documentOf('glued')}`,
      `head --lines=5 ${documentOf('long-flag')}`,
    ].join('; '),
  },
  // Of two places, the first one.
  { reads: ['twice'], text: `cat ${documentOf('twice')} /opt/other/skills/twice/SKILL.md` },
  { reads: ['single'], text: `printf 'a\\' ; cat ${documentOf('single')}` },
  { reads: ['double'], text: `printf "\\"" ; cat ${documentOf('double')}` },
  {
    reads: [],
    text: `cat "$HOME/skills/variable/SKILL.md" skills/bare/SKILL.md ${documentOf('group/below')} < ${documentOf('input')}`,
  },
  // A flag that is not known says nothing of the words behind it.
  { reads: [], text: `head -40 ${documentOf('unknown-flag')}` },
  // The shell refuses all of it, also the command that is whole.
  { reads: [], text: `cat ${documentOf('unclosed')}; echo 'and what else` },
  // A shell would say otherwise of these three.
  { reads: ['here'], text: `cat <<'END' > notes.md\ncat ${documentOf('here')}\nEND` },
  { reads: [], text: `cat \\\n${documentOf('continued')}` },
  { reads: [], text: `ls # first\ncat ${documentOf('after-a-comment')}` },
];

const running = (skill: string): string => `tools.exec_command({ cmd: "cat ${documentOf(skill)}" })`;

/** Pieces of JavaScript. */
export const SCRIPTS: readonly Written[] = [
  {
    reads: ['quoted', 'template'],
    text: [
      'await tools.exec_command({ cmd: "pwd" });',
      `const one = await tools.exec_command({ cmd: 'cat ${documentOf('quoted')}' }); // ${running('comment')}`,
      `/* ${running('long-comment')} */`,
      `const two = await tools.exec_command({ "cmd": \`set -e`,
      `cat ${documentOf('template')}\` });`,
    ].join('\n'),
  },
  {
    reads: ['escaped'],
    text: `await tools.exec_command({ note: 'cmd: "cat ${documentOf('note')}"', cmd: "ls\\ncat ${documentOf('esc\\aped')}" });`,
  },
  {
    reads: ['other-name'],
    text: [
      `text('${running('text')}');`,
      `my_${running('longer-name').slice('tools.'.length)};`,
      `await tools.exec_command({ command: "cat ${documentOf('other-name')}" });`,
      running('unfinished').slice(0, -1),
    ].join('\n'),
  },
  // The text that begins there.
  {
    reads: ['goes-on'],
    text: `await tools.exec_command({ cmd: "cat ${documentOf('goes-on')}" + " ${documentOf('added')}" });`,
  },
];
