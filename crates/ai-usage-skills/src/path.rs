//! Paths as texts, joined and resolved as Node does it, which looks at no disk.
//!
//! A path of the settings is answered to a page as it is, and a name of the disk that is no UTF-8 is read with U+FFFD in
//! the place of what cannot be read, so that nothing is found under it any more. The TypeScript application has both.

use std::io;
use std::path::Path;

/// The names below `directory`, as `path.join` gives them. None of them ends with a slash.
pub(crate) fn join(directory: &str, names: &[&str]) -> String {
    let mut path = directory.to_owned();
    for name in names {
        path.push('/');
        path.push_str(name);
    }
    normalized(&path)
}

/// The path from the root of the file system, as `path.resolve` gives it.
pub(crate) fn absolute(path: &str) -> io::Result<String> {
    if path.starts_with('/') {
        return Ok(normalized(path));
    }
    let here = std::env::current_dir()?;
    Ok(join(&here.to_string_lossy(), &[path]))
}

/// Where a link in `directory` leads that says `path`.
pub(crate) fn led_to(directory: &str, path: &str) -> io::Result<String> {
    if path.starts_with('/') {
        absolute(path)
    } else {
        absolute(&join(directory, &[path]))
    }
}

/// The path without a link in it, of something that is there.
pub(crate) fn canonical(path: &str) -> io::Result<String> {
    Ok(Path::new(path).canonicalize()?.to_string_lossy().into_owned())
}

/// The last name of a path that ends with one.
pub(crate) fn last(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Whether `path` is below `directory`. Both are from the root, and have neither `.` nor `..` in them.
pub(crate) fn is_below(directory: &str, path: &str) -> bool {
    let directory = directory.trim_end_matches('/');
    path.strip_prefix(directory)
        .and_then(|rest| rest.strip_prefix('/'))
        .is_some_and(|rest| !rest.is_empty())
}

pub(crate) fn is_same_or_below(directory: &str, path: &str) -> bool {
    directory == path || is_below(directory, path)
}

/// Without `.`, `..` and slashes that say nothing. A path that is not from the root may still begin with `..`.
fn normalized(path: &str) -> String {
    let is_absolute = path.starts_with('/');
    let mut names: Vec<&str> = Vec::new();
    for name in path.split('/') {
        match name {
            "" | "." => {}
            ".." if names.last().is_some_and(|last| *last != "..") => {
                names.pop();
            }
            ".." if is_absolute => {}
            name => names.push(name),
        }
    }
    let names = names.join("/");
    match (is_absolute, names.is_empty()) {
        (true, _) => format!("/{names}"),
        (false, true) => ".".to_owned(),
        (false, false) => names,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_joined_as_node_joins_them() {
        for (directory, name, expected) in [
            ("/a", "b", "/a/b"),
            ("/a//b/./c/../", "d", "/a/b/d"),
            ("/", "a", "/a"),
            ("/../..", "a", "/a"),
            ("a/../..", "b", "../b"),
            ("../../a", "b", "../../a/b"),
            (".", "a", "a"),
            ("a", "..", "."),
            (" /a", "b", " /a/b"),
        ] {
            assert_eq!(join(directory, &[name]), expected, "{directory} {name}");
        }
        assert_eq!(join("/home", &[".config", "ai-usage"]), "/home/.config/ai-usage");
    }

    #[test]
    fn a_link_leads_from_the_directory_that_it_is_in() {
        assert_eq!(led_to("/a/b", "../c").unwrap(), "/a/c");
        assert_eq!(led_to("/a/b", "/c/./d/").unwrap(), "/c/d");
        let here = std::env::current_dir().unwrap();
        assert_eq!(absolute("a/../b").unwrap(), here.join("b").to_str().unwrap());
    }

    #[test]
    fn a_name_that_begins_with_two_dots_is_below_its_directory() {
        assert!(is_below("/a/b", "/a/b/..hidden"));
        assert!(is_below("/", "/a"));
        assert!(!is_below("/a/b", "/a/b"));
        assert!(!is_below("/", "/"));
        assert!(is_same_or_below("/a/b", "/a/b"));
        assert!(!is_same_or_below("/a/b", "/a/bc"));
        assert!(!is_same_or_below("/a/b", "/a"));
    }
}
