//! The commands that read files, and what their flags say of the words after them.
//!
//! How many words a flag takes cannot be told from it. A guess would take a pattern for a file, or a file for a value. So
//! a command with a flag that is not in this table says nothing.

pub(super) struct Reader {
    name: &'static str,
    /// Its first operand is a pattern or a script, unless a flag brings one.
    pub(super) takes_pattern: bool,
    /// The flags of one letter, then those of them that take a value.
    short: &'static str,
    short_valued: &'static str,
    long: &'static [&'static str],
    long_valued: &'static [&'static str],
}

/// What a word with flags does to the words after it.
#[derive(Clone, Copy)]
pub(super) struct Flag {
    pub(super) brings_pattern: bool,
    pub(super) takes_next_word: bool,
}

impl Reader {
    /// `None` for a command that reads no file.
    pub(super) fn of(verb: &str) -> Option<&'static Self> {
        READERS.iter().find(|reader| reader.name == verb)
    }

    /// `None` for a flag that is not known, or that writes to the files.
    pub(super) fn flag(&self, word: &str) -> Option<Flag> {
        if self.name == "sed" && writes_in_place(word) {
            return None;
        }
        match word.strip_prefix("--") {
            // The end of the flags.
            Some("") => Some(Flag {
                brings_pattern: false,
                takes_next_word: false,
            }),
            Some(long) => self.long_flag(long),
            None => self.short_flags(word.strip_prefix('-')?),
        }
    }

    fn long_flag(&self, word: &str) -> Option<Flag> {
        let (name, value) = match word.split_once('=') {
            Some((name, value)) => (name, Some(value)),
            None => (word, None),
        };
        let is_valued = self.long_valued.contains(&name);
        let is_known = is_valued || (value.is_none() && self.long.contains(&name));
        is_known.then_some(Flag {
            brings_pattern: BRING_PATTERN.contains(&name),
            takes_next_word: is_valued && value.is_none(),
        })
    }

    /// The first letter that takes a value takes the rest of the word, or the next word when it is the last one.
    fn short_flags(&self, letters: &str) -> Option<Flag> {
        for (index, letter) in letters.char_indices() {
            if self.short_valued.contains(letter) {
                return Some(Flag {
                    brings_pattern: matches!(letter, 'e' | 'f'),
                    takes_next_word: index + letter.len_utf8() == letters.len(),
                });
            }
            if !self.short.contains(letter) {
                return None;
            }
        }
        Some(Flag {
            brings_pattern: false,
            takes_next_word: false,
        })
    }
}

/// `-i`, also behind other letters and before the ending of a copy.
fn writes_in_place(word: &str) -> bool {
    let is_short = word.strip_prefix('-').is_some_and(|letters| {
        let mut letters = letters.chars().take_while(char::is_ascii_alphabetic);
        letters.any(|letter| letter == 'i')
    });
    is_short || word.starts_with("--in-place")
}

const BRING_PATTERN: [&str; 4] = ["expression", "file", "regexp", "source"];

const READERS: [Reader; 13] = [
    Reader {
        name: "cat",
        takes_pattern: false,
        short: "AbEensTtuv",
        short_valued: "",
        long: &[
            "show-all",
            "number-nonblank",
            "show-ends",
            "number",
            "squeeze-blank",
            "show-tabs",
            "show-nonprinting",
        ],
        long_valued: &[],
    },
    Reader {
        name: "head",
        takes_pattern: false,
        short: "qvz",
        short_valued: "nc",
        long: &["quiet", "silent", "verbose", "zero-terminated"],
        long_valued: &["lines", "bytes"],
    },
    Reader {
        name: "tail",
        takes_pattern: false,
        short: "fFqvz",
        short_valued: "ncs",
        long: &["quiet", "silent", "verbose", "zero-terminated", "follow", "retry"],
        long_valued: &["lines", "bytes", "sleep-interval", "pid", "max-unchanged-stats"],
    },
    Reader {
        name: "nl",
        takes_pattern: false,
        short: "p",
        short_valued: "bdfhilnsvw",
        long: &["no-renumber"],
        long_valued: &[
            "body-numbering",
            "section-delimiter",
            "footer-numbering",
            "header-numbering",
            "line-increment",
            "join-blank-lines",
            "number-format",
            "number-separator",
            "starting-line-number",
            "number-width",
        ],
    },
    Reader {
        name: "wc",
        takes_pattern: false,
        short: "clLmw",
        short_valued: "",
        long: &["bytes", "chars", "lines", "max-line-length", "words"],
        long_valued: &["files0-from"],
    },
    Reader {
        name: "less",
        takes_pattern: false,
        short: "EFGImNQRSXin",
        short_valued: "jkoptx",
        long: &["quit-at-eof", "RAW-CONTROL-CHARS", "chop-long-lines"],
        long_valued: &["tabs", "prompt"],
    },
    Reader {
        name: "more",
        takes_pattern: false,
        short: "dfpcsu",
        short_valued: "n",
        long: &[],
        long_valued: &[],
    },
    Reader {
        name: "view",
        takes_pattern: false,
        short: "RmMnb",
        short_valued: "cuS",
        long: &[],
        long_valued: &[],
    },
    Reader {
        name: "bat",
        takes_pattern: false,
        short: "ApnA",
        short_valued: "lrHm",
        long: &[
            "plain",
            "number",
            "show-all",
            "no-config",
            "force-colorization",
            "list-themes",
        ],
        long_valued: &[
            "language",
            "style",
            "theme",
            "paging",
            "color",
            "decorations",
            "line-range",
            "wrap",
            "tabs",
            "italic-text",
            "map-syntax",
            "pager",
            "terminal-width",
        ],
    },
    Reader {
        name: "sed",
        takes_pattern: true,
        short: "nrsuEz",
        short_valued: "efl",
        long: &[
            "quiet",
            "silent",
            "regexp-extended",
            "separate",
            "unbuffered",
            "null-data",
            "debug",
            "posix",
            "sandbox",
        ],
        long_valued: &["expression", "file", "line-length"],
    },
    Reader {
        name: "grep",
        takes_pattern: true,
        short: "EFGPabcHhIiLlnoqRrsUvwxyzZ",
        short_valued: "ABCDdefm",
        long: &[
            "extended-regexp",
            "fixed-strings",
            "basic-regexp",
            "perl-regexp",
            "text",
            "byte-offset",
            "count",
            "with-filename",
            "no-filename",
            "ignore-case",
            "files-without-match",
            "files-with-matches",
            "line-number",
            "only-matching",
            "quiet",
            "silent",
            "recursive",
            "dereference-recursive",
            "no-messages",
            "invert-match",
            "word-regexp",
            "line-regexp",
            "null",
            "null-data",
            "initial-tab",
            "line-buffered",
            "no-ignore-case",
        ],
        long_valued: &[
            "after-context",
            "before-context",
            "context",
            "devices",
            "directories",
            "exclude",
            "exclude-dir",
            "exclude-from",
            "file",
            "include",
            "max-count",
            "regexp",
            "binary-files",
            "color",
            "colour",
            "label",
            "group-separator",
        ],
    },
    Reader {
        name: "rg",
        takes_pattern: true,
        short: "FLPSUVachilnopqsuvwxz",
        short_valued: "ABCDEMTdefgjmrt",
        long: &[
            "fixed-strings",
            "follow",
            "pcre2",
            "smart-case",
            "multiline",
            "count",
            "count-matches",
            "hidden",
            "ignore-case",
            "files-with-matches",
            "files-without-match",
            "line-number",
            "no-line-number",
            "only-matching",
            "no-filename",
            "with-filename",
            "quiet",
            "case-sensitive",
            "unrestricted",
            "invert-match",
            "word-regexp",
            "line-regexp",
            "null",
            "json",
            "files",
            "no-ignore",
            "no-heading",
            "heading",
            "vimgrep",
            "text",
            "search-zip",
            "trim",
            "stats",
            "debug",
            "no-config",
            "one-file-system",
            "crlf",
            "column",
            "block-buffered",
            "line-buffered",
        ],
        long_valued: &[
            "after-context",
            "before-context",
            "context",
            "dfa-size-limit",
            "encoding",
            "engine",
            "file",
            "glob",
            "iglob",
            "ignore-file",
            "max-columns",
            "max-count",
            "max-depth",
            "max-filesize",
            "regex-size-limit",
            "regexp",
            "replace",
            "sort",
            "sortr",
            "threads",
            "type",
            "type-add",
            "type-not",
            "colors",
            "color",
            "colour",
            "context-separator",
            "field-context-separator",
            "field-match-separator",
            "path-separator",
            "pre",
            "binary-files",
        ],
    },
    Reader {
        name: "awk",
        takes_pattern: true,
        short: "",
        short_valued: "Ffv",
        long: &["posix", "traditional", "lint"],
        long_valued: &["assign", "field-separator", "file", "source", "exec"],
    },
];
