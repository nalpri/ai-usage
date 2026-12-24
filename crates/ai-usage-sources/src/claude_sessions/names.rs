//! The texts that come back in many records of a transcript, each kept once.

use std::collections::HashMap;
use std::rc::Rc;

/// Stands for a text of [`Names`]. Two of them are equal when their texts are.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(super) struct Name(usize);

#[derive(Default)]
pub(super) struct Names {
    known: HashMap<Rc<str>, Name>,
    texts: Vec<Rc<str>>,
}

impl Names {
    pub(super) fn name(&mut self, text: &str) -> Name {
        if let Some(name) = self.known.get(text) {
            return *name;
        }
        let name = Name(self.texts.len());
        let text: Rc<str> = text.into();
        self.texts.push(Rc::clone(&text));
        self.known.insert(text, name);
        name
    }

    /// The text of a name that these gave.
    pub(super) fn text(&self, name: Name) -> &str {
        self.texts.get(name.0).map(AsRef::as_ref).unwrap_or_default()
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
    }
}
