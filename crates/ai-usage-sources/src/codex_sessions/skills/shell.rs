//! The words of a shell command, and which of them are files that it reads.

use super::flags::Reader;

/// The longest ones first.
const OPERATORS: [&str; 17] = [
    "&>>", "<<<", "&&", "&>", ";;", "<<", "<>", ">&", ">>", ">|", "||", "&", ";", "<", ">", "|", "\n",
];
/// They end one command and begin another. All others lead to a file or come from one.
const SEPARATORS: [&str; 7] = ["\n", "&", "&&", ";", ";;", "|", "||"];
const BLANKS: [char; 3] = [' ', '\t', '\r'];

enum Item {
    Word(Word),
    Operator(&'static str),
}

struct Word {
    text: String,
    /// So it is no flag.
    is_quoted: bool,
}

/// The files that the commands of a text read, as they are written there. A text whose quote never ends was refused by the
/// shell before it ran anything.
pub(super) fn files_of_text(text: &str) -> Vec<String> {
    let items = items(text).unwrap_or_default();
    let is_separator = |item: &Item| matches!(item, Item::Operator(operator) if SEPARATORS.contains(operator));
    items.split(is_separator).flat_map(files_of_command).collect()
}

/// The same of a command whose words were given one by one. What is in a word separates nothing then.
pub(super) fn files_of_words<'a>(words: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let word = |text: &str| {
        Item::Word(Word {
            text: text.to_owned(),
            is_quoted: false,
        })
    };
    let items: Vec<Item> = words.into_iter().map(word).collect();
    files_of_command(&items)
}

/// `None` when a quote never ends.
fn items(text: &str) -> Option<Vec<Item>> {
    let mut items = Vec::new();
    let mut rest = text;
    loop {
        rest = rest.trim_start_matches(BLANKS);
        // The rest is a comment.
        if rest.is_empty() || rest.starts_with('#') {
            return Some(items);
        }
        let operator = OPERATORS
            .into_iter()
            .find_map(|operator| Some((operator, rest.strip_prefix(operator)?)));
        if let Some((operator, after)) = operator {
            let is_descriptor = |word: &Word| {
                !word.is_quoted && !word.text.is_empty() && word.text.bytes().all(|byte| byte.is_ascii_digit())
            };
            // `2>` is one thing, whatever is between the two.
            if operator.contains(['<', '>']) && matches!(items.last(), Some(Item::Word(word)) if is_descriptor(word)) {
                items.pop();
            }
            items.push(Item::Operator(operator));
            rest = after;
        } else {
            let (word, after) = first_word(rest)?;
            items.push(Item::Word(word));
            rest = after;
        }
    }
}

/// The word at the start of a text, and what is behind it. `None` when a quote never ends.
fn first_word(text: &str) -> Option<(Word, &str)> {
    let mut word = Word {
        text: String::new(),
        is_quoted: false,
    };
    let mut characters = text.chars();
    loop {
        let rest = characters.as_str();
        let Some(character) = characters.next() else {
            return Some((word, rest));
        };
        match character {
            ' ' | '\t' | '\r' | '\n' | '&' | ';' | '<' | '>' | '|' => return Some((word, rest)),
            '\'' | '"' | '`' => {
                word.is_quoted = true;
                loop {
                    let inner = characters.next()?;
                    if inner == character {
                        break;
                    }
                    if inner == '\\' && character != '\'' {
                        word.text.push(characters.next()?);
                    } else {
                        word.text.push(inner);
                    }
                }
            }
            '\\' => word.text.extend(characters.next()),
            _ => word.text.push(character),
        }
    }
}

/// The files that one command reads. None of one that writes to its files, or whose flags are not all known.
fn files_of_command(items: &[Item]) -> Vec<String> {
    let mut files = Vec::new();
    let all_words = items.iter().filter_map(|item| match item {
        Item::Word(word) => Some(word),
        Item::Operator(_) => None,
    });
    let verb = all_words
        .map(|word| word.text.as_str())
        .find(|text| !is_assignment(text));
    let Some(reader) = verb.and_then(|verb| Reader::of(verb.rsplit('/').next()?)) else {
        return files;
    };
    let mut words = arguments(items);
    let mut has_pattern = !reader.takes_pattern;
    while let Some(word) = words.next() {
        if !word.is_quoted && word.text.len() > 1 && word.text.starts_with('-') {
            let Some(flag) = reader.flag(&word.text) else {
                return Vec::new();
            };
            has_pattern |= flag.brings_pattern;
            if flag.takes_next_word {
                words.next();
            }
        } else if has_pattern {
            files.push(word.text.clone());
        } else {
            has_pattern = true;
        }
    }
    files
}

/// The words behind the name of the command, without the files that its output goes to or that its input comes from.
fn arguments(items: &[Item]) -> impl Iterator<Item = &Word> {
    let before = std::iter::once(None).chain(items.iter().map(Some));
    let words = before.zip(items).filter_map(|pair| match pair {
        (Some(Item::Operator(_)), _) | (_, Item::Operator(_)) => None,
        (_, Item::Word(word)) => Some(word),
    });
    words.skip_while(|word| is_assignment(&word.text)).skip(1)
}

/// Whether a word sets a variable for the command behind it.
fn is_assignment(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        !name.starts_with(|first: char| first.is_ascii_digit())
            && !name.is_empty()
            && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    })
}
