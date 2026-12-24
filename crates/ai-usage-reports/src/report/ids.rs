//! The ids that Sessions name each other by, each of them kept once. Thousands of Sessions may name the same root, and
//! nothing says that its id is short.

use std::collections::HashMap;
use std::sync::Arc;

#[derive(Default)]
pub(super) struct Ids {
    ids: Vec<Arc<str>>,
    places: HashMap<Arc<str>, usize>,
}

impl Ids {
    /// A short name for the id, for whoever only asks whether two of them are the same. An empty id names nobody, and
    /// stays empty.
    pub(super) fn name(&mut self, id: String) -> String {
        if id.is_empty() {
            return id;
        }
        let id: Arc<str> = id.into();
        let next = self.ids.len();
        let place = *self.places.entry(Arc::clone(&id)).or_insert(next);
        if place == next {
            self.ids.push(id);
        }
        place.to_string()
    }

    /// The id with this name.
    pub(super) fn id(&self, name: &str) -> Option<Arc<str>> {
        self.ids.get(name.parse::<usize>().ok()?).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_is_kept_once() {
        let mut ids = Ids::default();
        let [first, other, again] = ["root", "7", "root"].map(|id| ids.name(id.to_owned()));
        assert_eq!(first, again);
        assert_ne!(first, other);
        let [first, again] = [first, again].map(|name| ids.id(&name).unwrap());
        assert!(Arc::ptr_eq(&first, &again));
        assert_eq!((&*first, &*ids.id(&other).unwrap()), ("root", "7"));
        assert_eq!(ids.name(String::new()), "");
        assert!(ids.id("").is_none());
    }
}
