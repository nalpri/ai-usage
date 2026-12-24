//! The names that the person gives to hosts in `~/.ssh/config`, which the addresses of their clones are written with. The
//! Rust counterpart of `readSshHostAliases` in `packages/local-machine/src/local-git.ts`.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;

use ai_usage_domain::text::{is_blank, trimmed};
use regex::Regex;

use crate::pattern::pattern;
use crate::small_files::text_of;

const MAX_CONFIG_BYTES: u64 = 256 * 1024;

/// Each name with the host it stands for, both in small letters. A file that cannot be read gives none, and those that it
/// includes are not looked at.
pub fn host_aliases(home: &Path) -> BTreeMap<String, String> {
    text_of(&home.join(".ssh/config"), MAX_CONFIG_BYTES)
        .map(|config| aliases_in(&config))
        .unwrap_or_default()
}

/// The first `HostName` of a name counts, as for `ssh`. A pattern and a `Match` name no single host.
fn aliases_in(config: &str) -> BTreeMap<String, String> {
    static ENTRY: LazyLock<Regex> = LazyLock::new(|| pattern(r"^\s*([^\s]+)\s*=?\s*([^\n\r\u{2028}\u{2029}]*?)\s*$"));
    let mut aliases = BTreeMap::new();
    let mut names = Vec::new();
    for line in config.split('\n') {
        if trimmed(line).starts_with('#') {
            continue;
        }
        let Some((_, [keyword, value])) = ENTRY.captures(line).map(|entry| entry.extract()) else {
            continue;
        };
        match keyword.to_lowercase().as_str() {
            "host" => {
                let written = value.split(is_blank);
                names = written
                    .filter(|name| !name.is_empty() && !name.contains(['*', '?', '!']))
                    .map(str::to_lowercase)
                    .collect();
            }
            "match" => names.clear(),
            "hostname" if !value.is_empty() => {
                let host = value.to_lowercase();
                for name in names.iter().filter(|name| **name != host) {
                    aliases.entry(name.clone()).or_insert_with(|| host.clone());
                }
            }
            _ => {}
        }
    }
    aliases
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;

    use tempfile::TempDir;

    use super::*;

    fn aliases_of(config: &str) -> Vec<(String, String)> {
        aliases_in(config).into_iter().collect()
    }

    fn named(names: &[(&str, &str)]) -> Vec<(String, String)> {
        let owned = |(name, host): &(&str, &str)| ((*name).to_owned(), (*host).to_owned());
        names.iter().map(owned).collect()
    }

    #[test]
    fn a_name_stands_for_the_host_it_sets() {
        let config = "Host GH-Work gh-home\r\n  HostName = GitHub.com\r\n  User git\n\
                      host\tlab\n\tHOSTNAME gitlab.example \n# Host none\n  HostName other.example\n";
        let expected = [
            ("gh-home", "github.com"),
            ("gh-work", "github.com"),
            ("lab", "gitlab.example"),
        ];
        assert_eq!(aliases_of(config), named(&expected));
    }

    #[test]
    fn what_names_no_single_host_is_passed_over() {
        let config = "HostName before.example\nHost * a? !b github.com c\nHostName github.com\n\
                      Match host d\nHostName d.example\nHost e\nHostName=e.example\nHostName\nHost\nHostName f.example";
        assert_eq!(aliases_of(config), named(&[("c", "github.com")]));
    }

    #[test]
    fn a_file_that_is_a_link_gives_none() {
        let home = TempDir::new().unwrap();
        assert!(host_aliases(home.path()).is_empty());
        fs::create_dir(home.path().join(".ssh")).unwrap();
        let (real, config) = (home.path().join("real"), home.path().join(".ssh/config"));
        fs::write(&real, "Host a\nHostName b").unwrap();
        symlink(&real, &config).unwrap();
        assert!(host_aliases(home.path()).is_empty());
        fs::rename(&real, &config).unwrap();
        assert_eq!(host_aliases(home.path()).len(), 1);
    }
}
