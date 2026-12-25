//! The digest that tells one state of a file from another.

use serde::Serialize;
use sha2::{Digest as _, Sha256};

/// A SHA-256 in lower-case hexadecimal digits.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Digest(String);

impl Digest {
    pub fn of(bytes: &[u8]) -> Self {
        Self(hex::encode(Sha256::digest(bytes)))
    }

    pub fn parse(text: &str) -> Option<Self> {
        let is_digit = |byte: u8| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte);
        (text.len() == 64 && text.bytes().all(is_digit)).then(|| Self(text.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[cfg(test)]
mod tests {
    use super::Digest;

    #[test]
    fn a_digest_has_one_spelling() {
        let digest = Digest::of(b"");
        assert!(digest.as_str().starts_with("e3b0c44298fc1c14"));
        assert_eq!(Digest::parse(digest.as_str()), Some(digest.clone()));
        for text in [
            "",
            "e3b0",
            &digest.as_str().to_uppercase(),
            &format!("{}\n", digest.as_str()),
        ] {
            assert_eq!(Digest::parse(text), None, "{text:?}");
        }
    }
}
