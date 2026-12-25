//! The commands that a piece of JavaScript runs with `exec_command({ cmd: "…" })`. It is not run, and hardly parsed: only
//! what is written out in such a call counts, and a call that never ends is none.

const FUNCTION: &str = "exec_command";
const QUOTES: [char; 3] = ['"', '\'', '`'];
const BLANKS: [char; 3] = [' ', '\t', '\n'];

pub(super) fn commands(snippet: &str) -> Vec<String> {
    // What a comment says was not run.
    let snippet = without_comments(snippet);
    let calls = calls(&snippet).into_iter();
    calls
        .filter_map(|call| text_of(call, "cmd").or_else(|| text_of(call, "command")))
        .collect()
}

/// A blank stands for each comment.
fn without_comments(snippet: &str) -> String {
    let mut kept = String::with_capacity(snippet.len());
    let mut rest = snippet;
    while let Some(index) = rest.find(['"', '\'', '`', '/']) {
        let (before, found) = rest.split_at(index);
        kept.push_str(before);
        rest = if let Some(comment) = found.strip_prefix("/*") {
            kept.push(' ');
            comment.split_once("*/").map_or("", |(_, after)| after)
        } else if found.starts_with("//") {
            kept.push(' ');
            // The end of the line is no part of it.
            found.find('\n').map_or("", |end| found.split_at(end).1)
        } else {
            let after = match found.strip_prefix('/') {
                Some(after) => after,
                None => literal(found).map_or("", |(_, after)| after),
            };
            kept.push_str(until(found, after));
            after
        };
    }
    kept.push_str(rest);
    kept
}

/// A bracket that something has to close.
struct Open<'a> {
    closer: char,
    /// What is behind it, when it is the one of a call.
    call: Option<&'a str>,
}

/// What is between the parentheses of each call. A call in the arguments of another one is a part of that one, and one that
/// something else closes is none.
fn calls(snippet: &str) -> Vec<&str> {
    // With how much of the snippet was left where each one began.
    let mut calls: Vec<(usize, &str)> = Vec::new();
    let mut open: Vec<Open<'_>> = Vec::new();
    let mut rest = snippet;
    while let Some(index) = rest.find(['"', '\'', '`', '(', '[', '{', ')', ']', '}']) {
        let found = rest.split_at(index).1;
        let mut characters = found.chars();
        let bracket = |closer| Open { closer, call: None };
        match characters.next() {
            Some('(') => {
                let before = until(snippet, found).strip_suffix(FUNCTION);
                open.push(Open {
                    closer: ')',
                    call: before
                        .filter(|before| !ends_in_word(before))
                        .map(|_| characters.as_str()),
                });
            }
            Some('[') => open.push(bracket(']')),
            Some('{') => open.push(bracket('}')),
            Some(closer @ (')' | ']' | '}')) => match open.pop() {
                Some(opened) if opened.closer == closer => {
                    if let Some(behind) = opened.call {
                        while calls.pop_if(|(left, _)| *left < behind.len()).is_some() {}
                        calls.push((behind.len(), until(behind, found)));
                    }
                }
                _ => open.clear(),
            },
            _ => match literal(found) {
                Some((_, after)) => {
                    rest = after;
                    continue;
                }
                None => break,
            },
        }
        rest = characters.as_str();
    }
    calls.into_iter().map(|(_, arguments)| arguments).collect()
}

/// The text that `name` has in the arguments of a call. A name inside another text is none.
fn text_of(call: &str, name: &str) -> Option<String> {
    let mut rest = call;
    while let Some(first) = rest.chars().next() {
        let named = if QUOTES.contains(&first) {
            let (text, after) = literal(rest)?;
            rest = after;
            (text == name).then_some(after)
        } else {
            let named = rest.strip_prefix(name).filter(|_| !ends_in_word(until(call, rest)));
            rest = named.or_else(|| rest.strip_prefix(first))?;
            named
        };
        if let Some(value) = named.and_then(|after| after.trim_start_matches(BLANKS).strip_prefix(':')) {
            return literal(value.trim_start_matches(BLANKS)).map(|(text, _)| text);
        }
    }
    None
}

/// The beginning of a text, up to `rest`, which is its end.
fn until<'a>(text: &'a str, rest: &str) -> &'a str {
    text.split_at(text.len() - rest.len()).0
}

fn ends_in_word(text: &str) -> bool {
    text.ends_with(|last: char| last.is_ascii_alphanumeric() || matches!(last, '_' | '$'))
}

/// The text whose quote is at the start, and what is behind it. `None` when there is no quote, or when it is never closed.
fn literal(text: &str) -> Option<(String, &str)> {
    let mut characters = text.chars();
    let quote = characters.next().filter(|first| QUOTES.contains(first))?;
    let mut value = String::new();
    while let Some(character) = characters.next() {
        if character == quote {
            return Some((value, characters.as_str()));
        }
        if character != '\\' {
            value.push(character);
            continue;
        }
        value.push(match characters.next()? {
            'n' => '\n',
            'r' => '\r',
            't' => '\t',
            escaped => escaped,
        });
    }
    None
}
