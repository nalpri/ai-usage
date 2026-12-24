//! The secret that lets a client talk to an engine.

use std::fmt;

use sha2::{Digest as _, Sha256};
use uuid::Uuid;

use crate::bounds::{LARGEST_TOKEN, SMALLEST_TOKEN};
use crate::reading::{Field, Read};

/// It has no `Display` and no JSON, and its `Debug` shows nothing of it.
#[derive(Clone)]
pub struct Token(String);

impl Token {
    /// A token for one life of an engine, of 244 random bits.
    pub fn random() -> Self {
        Self(format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple()))
    }

    pub(crate) fn read(field: &Field<'_>) -> Read<Self> {
        let text = field.text()?;
        let is_token = (SMALLEST_TOKEN..=LARGEST_TOKEN).contains(&text.len())
            && text
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'));
        if !is_token {
            return field.refused("Expected a token");
        }
        Ok(Self(text.to_owned()))
    }

    /// Whether `presented` is this token. How long it takes says nothing about how much of it was right.
    pub fn is(&self, presented: &str) -> bool {
        Sha256::digest(&self.0) == Sha256::digest(presented)
    }

    pub(crate) fn reveal(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Token {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("[REDACTED]")
    }
}
