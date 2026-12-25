//! The texts that come back in many records of a transcript, each kept once.

use std::collections::HashMap;
use std::rc::Rc;

/// Stands for a text of [`Names`]. Two of them are equal when their texts are.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(super) struct Name {
    place: usize,
    /// The text has half of a character, for which it holds U+FFFD. It is the name of nobody, and another one than the
    /// same text that was whole.
    pub(super) is_broken: bool,
}

#[derive(Default)]
pub(super) struct Names {
    /// The places of the texts.
    known: HashMap<Rc<str>, usize>,
    texts: Vec<Rc<str>>,
}

impl Names {
    pub(super) fn name(&mut self, text: &str) -> Name {
        self.name_of(text, false)
    }

    pub(super) fn name_of(&mut self, text: &str, is_broken: bool) -> Name {
        if let Some(place) = self.known.get(text) {
            return Name {
                place: *place,
                is_broken,
            };
        }
        let place = self.texts.len();
        let text: Rc<str> = text.into();
        self.texts.push(Rc::clone(&text));
        self.known.insert(text, place);
        Name { place, is_broken }
    }

    /// The text of a name that these gave.
    pub(super) fn text(&self, name: Name) -> &str {
        self.texts.get(name.place).map(AsRef::as_ref).unwrap_or_default()
    }

    pub(super) fn owned(&self, name: Name) -> String {
        self.text(name).to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::Names;

    #[test]
    fn a_text_has_one_name() {
        let mut names = Names::default();
        let (first, second) = (names.name("first"), names.name("second"));
        assert_eq!(names.name("first"), first);
        assert_ne!(first, second);
        assert_eq!(names.text(second), "second");
        let broken = names.name_of("first", true);
        assert_ne!(broken, first);
        assert_eq!(names.text(broken), "first");
    }
}
