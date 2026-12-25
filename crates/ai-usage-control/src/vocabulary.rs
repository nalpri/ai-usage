//! The closed lists of words of the protocol.

/// A word of a closed list.
pub(crate) trait Word: Sized {
    fn from_text(text: &str) -> Option<Self>;
}

impl Word for ai_usage_config::catalogue::SourceId {
    fn from_text(text: &str) -> Option<Self> {
        Self::parse(text)
    }
}

macro_rules! words_of_work_threads {
    ($($name:ident),+) => {
        $(impl Word for ai_usage_domain::work_thread::$name {
            fn from_text(text: &str) -> Option<Self> {
                Self::parse(text)
            }
        })+
    };
}
words_of_work_threads!(FollowState, TaskIntent, LinkKind, WaitKind);

/// An enum whose variants are written as the given words.
macro_rules! vocabulary {
    ($(#[$meta:meta])* pub enum $name:ident { $($(#[$variant_meta:meta])* $variant:ident = $text:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
        pub enum $name {
            $($(#[$variant_meta])* $variant),+
        }

        impl $name {
            pub const ALL: &'static [Self] = &[$(Self::$variant),+];

            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $text),+
                }
            }

            pub fn parse(text: &str) -> Option<Self> {
                Self::ALL.iter().copied().find(|word| word.as_str() == text)
            }
        }

        impl $crate::vocabulary::Word for $name {
            fn from_text(text: &str) -> Option<Self> {
                Self::parse(text)
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str(self.as_str())
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }
    };
}

pub(crate) use vocabulary;
