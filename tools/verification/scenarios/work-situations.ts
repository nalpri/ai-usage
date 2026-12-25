import {
  branchesRead,
  type CodexTranscript,
  codexRead,
  type DesktopSession,
  desktopRead,
  july,
  report,
  type Session,
  type Write,
} from './work-writes';

/** Tasks, and what each source told of them. */
export interface Situation {
  readonly codex?: readonly CodexTranscript[];
  readonly desktop?: readonly DesktopSession[];
  /** What the files of Claude Desktop said a day before, if that was something else. */
  readonly desktopBefore?: readonly DesktopSession[];
  readonly facts?: readonly Write[];
  readonly sessions?: readonly Session[];
  readonly tasks: readonly Write[];
}

/** The day on which Codex was read for the first time. A transcript that did not change since then was read then. */
const FIRST_LOOK = july(5);

/** The writes that bring all of these about, in the order in which the application comes to know them. */
export const writesOf = (situations: readonly Situation[]): Write[] => {
  const transcripts = situations.flatMap(({ codex = [] }) => codex);
  return [
    report(situations.flatMap(({ sessions = [] }) => sessions)),
    ...situations.flatMap(({ tasks }) => tasks),
    branchesRead(),
    ...situations.flatMap(({ facts = [] }) => facts),
    ...codexRead(
      FIRST_LOOK,
      transcripts.filter(({ lastEventAt }) => lastEventAt < FIRST_LOOK),
    ),
    ...codexRead(july(15), transcripts),
    desktopRead(
      july(14, '08:15'),
      situations.flatMap(({ desktopBefore = [] }) => desktopBefore),
    ),
    desktopRead(
      july(15),
      situations.flatMap(({ desktop = [] }) => desktop),
    ),
  ];
};
