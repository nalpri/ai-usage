//! Whether a command of the shell runs Codex, and which thread it goes on with.
//!
//! Only plain commands are read, one after the other. An expansion, a pipe or a group may do anything: the command that
//! has one says nothing, and nothing here is ever run.

/// A command that runs Codex at least once.
pub(super) struct CodexCommand {
    /// Its output is the one of a single new run of Codex, so the thread that it names is the one of that run.
    pub(super) names_its_thread: bool,
    /// A thread that its output names was run, for nothing else could have written it.
    pub(super) names_resumed_threads: bool,
    pub(super) resumed: Vec<ResumedThread>,
}

pub(super) struct ResumedThread {
    pub(super) id: String,
    /// The whole command fails when this run does.
    pub(super) shares_exit_status: bool,
}

/// `None` when the command does not run Codex, or when it cannot be told.
pub(super) fn codex_command(command: &str) -> Option<CodexCommand> {
    let commands = Parser::default().commands(command)?;
    // What comes before a semicolon does not change the exit status of the whole.
    let (_, earlier) = commands.split_last()?;
    let last_semicolon = earlier.iter().rposition(|command| command.end == End::Semicolon);
    let last_chain = last_semicolon.map_or(0, |last| last + 1);
    let is_status_reliable = commands.iter().all(Command::keeps_exit_status);
    let mut runs = 0;
    let mut has_other_output = false;
    let mut has_unknown_output = false;
    let mut resumed = Vec::new();
    for (index, command) in commands.iter().enumerate() {
        let words = command.words.as_deref();
        if let Some(run) = words.and_then(CodexRun::of) {
            runs += 1;
            resumed.extend(run.resumed.map(|id| ResumedThread {
                id,
                shares_exit_status: is_status_reliable && index >= last_chain,
            }));
        } else if !words.is_some_and(is_quiet) {
            // A copy of a log in the same output would name a thread that this command did not run.
            has_other_output = true;
            has_unknown_output |= !command.only_prints_status;
        }
    }
    (runs > 0).then_some(CodexCommand {
        names_its_thread: !has_other_output && runs == 1 && resumed.is_empty(),
        names_resumed_threads: !has_unknown_output,
        resumed,
    })
}

/// Whether the text is the id of a thread of Codex.
pub(super) fn is_thread_id(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

struct Command {
    end: End,
    /// It is `echo exit=$?`, whose output is known though it has an expansion.
    only_prints_status: bool,
    /// `None` when an expansion makes them unknown.
    words: Option<Vec<Word>>,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum End {
    And,
    Semicolon,
    Last,
}

struct Word {
    text: String,
    kind: WordKind,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum WordKind {
    /// Of a variable, before the name of the command.
    Assignment,
    Plain,
    Redirection,
}

impl Command {
    fn new(words: Vec<Word>, is_literal: bool, end: End) -> Self {
        let is_status =
            |words: &[Word]| matches!(words, [echo, status] if echo.text == "echo" && status.text == "exit=$?");
        Self {
            end,
            only_prints_status: without_redirections(&words).is_some_and(is_status),
            words: is_literal.then_some(words),
        }
    }

    /// Whether the command does nothing that could hide the failure of another one.
    fn keeps_exit_status(&self) -> bool {
        const HARMLESS: [&str; 6] = ["echo", "printf", "cat", "grep", "true", "false"];
        if self.only_prints_status {
            return true;
        }
        let Some(words) = &self.words else {
            return false;
        };
        let program = words.iter().find(|word| word.kind != WordKind::Assignment);
        without_redirections(words).is_some()
            && (CodexRun::of(words).is_some()
                || is_quiet(words)
                || program.is_some_and(|program| HARMLESS.contains(&program.text.as_str())))
    }
}

/// The words before the redirections, which have to come last. `None` when they do not, or when one has no file.
fn without_redirections(words: &[Word]) -> Option<&[Word]> {
    let first = words.iter().position(|word| word.kind == WordKind::Redirection);
    let (before, redirections) = words.split_at_checked(first.unwrap_or(words.len()))?;
    let mut rest = redirections.iter();
    while let Some(operator) = rest.next() {
        if operator.kind != WordKind::Redirection {
            return None;
        }
        if operator.text != "2>&1" {
            let file = rest.next()?;
            if file.kind == WordKind::Redirection || file.text.is_empty() {
                return None;
            }
        }
    }
    Some(before)
}

/// Whether the command only sets variables or changes the directory, which writes nothing. `cd -` does.
fn is_quiet(words: &[Word]) -> bool {
    let start = words.iter().position(|word| word.kind != WordKind::Assignment);
    match start.and_then(|start| words.get(start..)) {
        None => true,
        Some([program, directory]) => program.text == "cd" && !directory.text.starts_with('-'),
        Some(_) => false,
    }
}

/// `codex exec`, with its arguments understood.
struct CodexRun {
    resumed: Option<String>,
}

impl CodexRun {
    fn of(words: &[Word]) -> Option<Self> {
        const OPTIONS_WITH_A_VALUE: [&str; 20] = [
            "-c",
            "--config",
            "-m",
            "--model",
            "-s",
            "--sandbox",
            "-p",
            "--profile",
            "-C",
            "--cd",
            "-i",
            "--image",
            "-o",
            "--output-last-message",
            "--output-schema",
            "--color",
            "--add-dir",
            "--enable",
            "--disable",
            "--local-provider",
        ];
        const FLAGS: [&str; 8] = [
            "--json",
            "--full-auto",
            "--dangerously-bypass-approvals-and-sandbox",
            "--skip-git-repo-check",
            "--ephemeral",
            "--oss",
            "--last",
            "--all",
        ];
        let mut arguments = codex_exec_arguments(without_redirections(words)?)?.iter();
        let mut is_resumed = false;
        let mut positional = Vec::new();
        while let Some(Word { text, .. }) = arguments.next() {
            let option = text.split_once('=').map_or(text.as_str(), |(option, _)| option);
            if text == "--" {
                positional.extend(arguments.by_ref().map(|word| word.text.as_str()));
            } else if OPTIONS_WITH_A_VALUE.contains(&option) {
                if !text.contains('=') {
                    arguments.next()?;
                }
            } else if FLAGS.contains(&text.as_str()) {
                // It has no value.
            } else if text.starts_with('-') && text != "-" {
                // It may ask for the help, or be an option of another version.
                return None;
            } else if !is_resumed && positional.is_empty() && text == "resume" {
                is_resumed = true;
            } else {
                positional.push(text);
            }
        }
        if positional.len() > if is_resumed { 2 } else { 1 } {
            return None;
        }
        let thread = positional.first().filter(|id| is_resumed && is_thread_id(id));
        Some(Self {
            resumed: thread.map(|id| id.to_ascii_lowercase()),
        })
    }
}

/// What follows `codex exec`, behind variables, `env` and `timeout`.
fn codex_exec_arguments(words: &[Word]) -> Option<&[Word]> {
    let is_text = |word: &Word, text: &str| word.text == text;
    let start = words.iter().position(|word| word.kind != WordKind::Assignment)?;
    let mut words = words.get(start..)?;
    if let Some((_, rest)) = words.split_first().filter(|(first, _)| is_text(first, "env")) {
        words = rest;
        if let Some((_, rest)) = words
            .split_first()
            .filter(|(first, _)| is_text(first, "-i") || is_text(first, "--ignore-environment"))
        {
            words = rest;
        }
        while let Some((_, rest)) = words.split_first().filter(|(first, _)| is_assignment(&first.text)) {
            words = rest;
        }
    }
    if let Some((_, rest)) = words.split_first().filter(|(first, _)| is_text(first, "timeout")) {
        let (_, rest) = rest.split_first().filter(|(first, _)| is_seconds(&first.text))?;
        words = rest;
    }
    let (program, rest) = words.split_first()?;
    let (command, arguments) = rest.split_first()?;
    let is_codex = program.text == "codex" || program.text.ends_with("/codex");
    (is_codex && is_text(command, "exec")).then_some(arguments)
}

/// Whether the word gives a variable its value.
fn is_assignment(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        name.starts_with(|first: char| first.is_ascii_alphabetic() || first == '_')
            && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    })
}

fn is_seconds(word: &str) -> bool {
    let (whole, part) = word
        .split_once('.')
        .map_or((word, None), |(whole, part)| (whole, Some(part)));
    let is_number = |digits: &str| !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit());
    is_number(whole) && part.is_none_or(is_number)
}

/// Cuts a line of the shell into commands and words.
#[derive(Default)]
struct Parser {
    commands: Vec<Command>,
    words: Vec<Word>,
    word: String,
    /// There is a word, which may still be empty.
    is_in_word: bool,
    /// Its first `=` was read, so what comes next is no name of a variable.
    is_past_name: bool,
    /// Something before its first `=` was quoted, so the word is no assignment.
    is_quoted_name: bool,
    has_expansion: bool,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Quote {
    Single,
    Double,
}

impl Parser {
    /// `None` for what is no list of plain commands.
    fn commands(mut self, line: &str) -> Option<Vec<Command>> {
        let mut rest = line.chars();
        let mut quote = None;
        let mut needs_a_command = false;
        while let Some(character) = rest.next() {
            if quote == Some(Quote::Single) {
                if character == '\'' {
                    quote = None;
                } else {
                    self.push(character);
                }
                continue;
            }
            if character == '\\' {
                self.escape(rest.next()?, quote);
                continue;
            }
            let next = rest.clone().next();
            if character == '`' || (character == '$' && next == Some('(')) {
                return None;
            }
            self.has_expansion |= character == '$';
            if quote == Some(Quote::Double) {
                if character == '"' {
                    quote = None;
                } else {
                    self.push(character);
                }
                continue;
            }
            match character {
                '"' | '\'' => {
                    self.quote_name();
                    quote = Some(if character == '"' { Quote::Double } else { Quote::Single });
                    self.is_in_word = true;
                }
                ';' => {
                    self.end_command(End::Semicolon)?;
                    needs_a_command = false;
                }
                '&' if next == Some('&') => {
                    rest.next();
                    self.end_command(End::And)?;
                    needs_a_command = true;
                }
                '>' | '<' => self.redirect(character, &mut rest)?,
                '|' | '&' | '(' | ')' | '{' | '}' | '#' | '\n' | '\r' => return None,
                ' ' | '\t' => self.end_word(),
                _ => {
                    self.has_expansion |= matches!(character, '*' | '?' | '[' | ']');
                    self.push(character);
                    self.is_in_word = true;
                }
            }
        }
        if quote.is_some() {
            return None;
        }
        self.end_word();
        if self.words.is_empty() {
            return (!needs_a_command && !self.commands.is_empty()).then_some(self.commands);
        }
        self.end_command(End::Last)?;
        Some(self.commands)
    }

    fn escape(&mut self, character: char, quote: Option<Quote>) {
        // The line goes on below.
        if character == '\n' {
            return;
        }
        self.quote_name();
        if quote == Some(Quote::Double) && !matches!(character, '$' | '`' | '"' | '\\') {
            self.word.push('\\');
        }
        self.push(character);
        self.is_in_word = true;
    }

    fn quote_name(&mut self) {
        self.is_quoted_name |= !self.is_past_name;
    }

    fn push(&mut self, character: char) {
        self.is_past_name |= character == '=';
        self.word.push(character);
    }

    fn redirect(&mut self, character: char, rest: &mut std::str::Chars<'_>) -> Option<()> {
        let is_number = !self.word.is_empty() && self.word.bytes().all(|byte| byte.is_ascii_digit());
        let is_descriptor = self.is_in_word && !self.is_quoted_name && is_number;
        if is_descriptor {
            if self.word != "2" || character != '>' {
                return None;
            }
            self.word.clear();
            self.is_in_word = false;
        }
        self.end_word();
        let after = rest.as_str();
        let operator = if character == '>' && after.starts_with('>') {
            rest.next();
            if is_descriptor { "2>>" } else { ">>" }
        } else if is_descriptor && after.starts_with("&1") {
            rest.nth(1);
            "2>&1"
        } else if character == '<' && after.starts_with('<') {
            return None;
        } else if is_descriptor {
            "2>"
        } else if character == '>' {
            ">"
        } else {
            "<"
        };
        self.words.push(Word {
            text: operator.to_owned(),
            kind: WordKind::Redirection,
        });
        Some(())
    }

    fn end_word(&mut self) {
        if !self.is_in_word {
            return;
        }
        let text = std::mem::take(&mut self.word);
        let is_assignment = !self.is_quoted_name && is_assignment(&text);
        self.words.push(Word {
            text,
            kind: if is_assignment {
                WordKind::Assignment
            } else {
                WordKind::Plain
            },
        });
        self.is_in_word = false;
        self.is_past_name = false;
        self.is_quoted_name = false;
    }

    /// `None` when there is no command before the end.
    fn end_command(&mut self, end: End) -> Option<()> {
        self.end_word();
        let words = std::mem::take(&mut self.words);
        if words.is_empty() {
            return None;
        }
        let has_expansion = std::mem::take(&mut self.has_expansion);
        self.commands.push(Command::new(words, !has_expansion, end));
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::codex_command;

    /// Looking through the whole word at each quote would take minutes.
    #[test]
    fn a_long_name_with_many_quotes_is_read_at_once() {
        let command = format!("{}{}=1 codex exec a", "a".repeat(1024 * 1024), "''".repeat(500_000));
        let start = Instant::now();
        assert!(codex_command(&command).is_none());
        assert!(start.elapsed() < Duration::from_secs(10), "{:?}", start.elapsed());
    }
}
