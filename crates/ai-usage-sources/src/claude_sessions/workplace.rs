//! Where a Session worked: its folders, branches and pull requests, as its records say.
//!
//! The transcript does not name the repository. The folders lead to it, and may lead elsewhere the next time.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::is_longer;
use ai_usage_domain::text_order::TextOrder;
use serde::{Deserialize, Serialize};
use url::Url;

use super::names::{Name, Names};
use super::record::{self, Content, Event};

const MAX_FOLDERS: usize = 64;
const MAX_BRANCHES: usize = 32;
const MAX_PULL_REQUESTS: usize = 16;
const MAX_TEXT_UNITS: usize = 256;
const MAX_URL_UNITS: usize = 2048;

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Workplace {
    /// The first one is where the Session was started. The later ones are there once.
    pub folders: Vec<String>,
    pub last_folder: Option<String>,
    pub branches: Vec<Branch>,
    pub pull_requests: Vec<PullRequest>,
    /// Its records name a branch or a pull request, understood or not.
    pub has_versions: bool,
    /// Some of the branches or pull requests could not be understood, or were too many. Several folders say so only when
    /// they are not of one repository, which the records do not tell.
    pub is_partial: bool,
}

/// A branch, for as long as no other one was named.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Branch {
    pub name: String,
    pub first: Instant,
    pub last: Instant,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PullRequest {
    pub url: String,
    pub number: Option<u64>,
    pub repository: Option<String>,
    pub at: Instant,
    /// The Session itself says that it is its work. An agent repeats what the Session that started it says.
    pub is_linked: bool,
}

impl Workplace {
    /// The events are in the order of their dates.
    pub(super) fn of(events: &[Event], is_agent_file: bool, names: &Names, order: &TextOrder) -> Self {
        let mut found = Self::default();
        let mut folders = HashSet::new();
        let mut last_folder = None;
        let mut pull_requests = PullRequests::default();
        let mut is_agent = is_agent_file;
        for event in events {
            is_agent |= event.is_sidechain;
            if let Some(folder) = event.folder {
                last_folder = Some(folder);
                if folders.len() < MAX_FOLDERS && folders.insert(folder) {
                    found.folders.push(names.owned(folder));
                }
            }
            match event.branch {
                record::Branch::NotSaid => {}
                record::Branch::Named(name) => found.add_branch(names.text(name), event.at, order),
                record::Branch::Unreadable => found.refuse(),
            }
            if let Content::PullRequest(link) = &event.content {
                found.has_versions = true;
                let is_read = link
                    .as_ref()
                    .is_some_and(|link| pull_requests.add(link, event.at, is_agent, names));
                found.is_partial |= !is_read;
            }
        }
        found.last_folder = last_folder.map(|folder| names.owned(folder));
        let (pull_requests, are_too_many) = pull_requests.first_ones(order);
        found.pull_requests = pull_requests;
        found.is_partial |= are_too_many;
        found
    }

    fn refuse(&mut self) {
        self.has_versions = true;
        self.is_partial = true;
    }

    fn add_branch(&mut self, name: &str, at: Instant, order: &TextOrder) {
        self.has_versions = true;
        if !is_bounded(name) {
            self.is_partial = true;
            return;
        }
        if let Some(branch) = self.branches.last_mut().filter(|branch| branch.name == name) {
            branch.last = at;
            return;
        }
        // The branches of a row are in the order of the texts of their dates, which is another one before the year 0 and
        // after 9999.
        let is_after = |last: &Branch| order.compare(&last.first.to_string(), &at.to_string()).is_le();
        if self.branches.len() < MAX_BRANCHES && self.branches.last().is_none_or(is_after) {
            self.branches.push(Branch {
                name: name.to_owned(),
                first: at,
                last: at,
            });
        } else {
            self.is_partial = true;
        }
    }
}

/// Each address once.
#[derive(Default)]
struct PullRequests {
    found: Vec<PullRequest>,
    places: HashMap<String, usize>,
    /// Claude Code writes the same link again and again.
    read: HashMap<Name, Option<String>>,
}

impl PullRequests {
    /// `false` when the link cannot be understood.
    fn add(&mut self, link: &record::PullRequest, at: Instant, is_agent: bool, names: &Names) -> bool {
        let repository = link.repository.map(|repository| names.text(repository));
        let url = self.read.entry(link.url).or_insert_with(|| page(names.text(link.url)));
        let (Some(url), true) = (url.as_ref(), repository.is_none_or(is_bounded)) else {
            return false;
        };
        let place = *self.places.entry(url.clone()).or_insert(self.found.len());
        let is_linked = link.is_own && !is_agent;
        let pull_request = || PullRequest {
            url: url.clone(),
            number: link.number,
            repository: repository.map(str::to_owned),
            at,
            is_linked,
        };
        match self.found.get_mut(place) {
            Some(known) if is_linked => *known = pull_request(),
            Some(_) => {}
            None => self.found.push(pull_request()),
        }
        true
    }

    /// The first ones, and whether there are more.
    fn first_ones(self, order: &TextOrder) -> (Vec<PullRequest>, bool) {
        let mut found = self.found;
        found.sort_by(|left, right| {
            let by_date = order.compare(&left.at.to_string(), &right.at.to_string());
            by_date.then_with(|| order.compare(&left.url, &right.url))
        });
        let are_too_many = found.len() > MAX_PULL_REQUESTS;
        found.truncate(MAX_PULL_REQUESTS);
        (found, are_too_many)
    }
}

/// Whether a text has a length and no control character.
fn is_bounded(text: &str) -> bool {
    !text.is_empty() && !is_longer(text, MAX_TEXT_UNITS) && !text.bytes().any(|byte| byte.is_ascii_control())
}

/// An address that holds no secret and leads to a page, in the spelling of browsers.
fn page(text: &str) -> Option<String> {
    if is_longer(text, MAX_URL_UNITS) {
        return None;
    }
    let mut url = Url::parse(text).ok()?;
    let is_empty = |part: Option<&str>| part.is_none_or(str::is_empty);
    let is_bare = url.username().is_empty()
        && is_empty(url.password())
        && is_empty(url.query())
        && is_empty(url.fragment())
        && !is_empty(url.host_str());
    if url.scheme() != "https" || !is_bare {
        return None;
    }
    url.set_query(None);
    url.set_fragment(None);
    let url = String::from(url);
    // That spelling may be longer than what was written, and a row holds no longer one.
    (!is_longer(&url, MAX_URL_UNITS)).then_some(url)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use super::*;

    /// The reference stops there, and with it the whole collection.
    #[test]
    fn an_address_that_is_too_long_when_it_is_written_out_is_none() {
        let address = |letters| format!("https://a/é{}", "x".repeat(letters));
        assert_eq!(page(&address(2032)).unwrap().len(), MAX_URL_UNITS);
        assert_eq!(page(&address(2033)), None);
    }

    /// The reference stops there too.
    #[test]
    fn a_branch_whose_date_comes_before_the_last_one_as_a_text_is_left_out() {
        let order = TextOrder::new().unwrap();
        let day = 24 * 60 * 60 * 1000;
        let last_of_9999 = 253_402_300_799_999;
        for (first, second) in [
            (-62_230_000_000_000, -62_230_000_000_000 + 370 * day),
            (last_of_9999, last_of_9999 + 1),
        ] {
            let [first, second] = [first, second].map(|ms| Instant::from_ms(ms).unwrap());
            let mut found = Workplace::default();
            found.add_branch("one", first, &order);
            found.add_branch("two", second, &order);
            found.add_branch("one", second, &order);
            let names: Vec<_> = found
                .branches
                .iter()
                .map(|branch| (branch.name.as_str(), branch.last))
                .collect();
            assert_eq!((names, found.is_partial), (vec![("one", second)], true), "{first}");
        }
    }
}
