//! The tokens that each project spent on each model, with the smaller projects and models told as one. The Rust counterpart
//! of `packages/report-core/src/observatory.ts`.

use std::collections::HashSet;

use ai_usage_domain::text::is_longer;
use ai_usage_store::StoreFailure;
use ai_usage_store::report_breakdown::{FlowPart, FlowParts};
use ai_usage_store::text_order::TextOrder;
use indexmap::IndexMap;

const MAX_PROJECTS: usize = 8;
const MAX_MODELS: usize = 12;
/// In UTF-16 units.
const MAX_NAME_LENGTH: usize = 2048;
const MAX_TOKENS: u64 = (1 << 53) - 1;

#[derive(Clone, Debug, PartialEq)]
pub struct TokenFlow {
    pub sessions: u64,
    /// The Sessions that are not known whole.
    pub partial_sessions: u64,
    /// The tokens of all the links.
    pub total: u64,
    /// By the project, then by the model.
    pub links: Vec<TokenFlowLink>,
}

/// It has a token at least.
#[derive(Clone, Debug, PartialEq)]
pub struct TokenFlowLink {
    /// `None` for all the projects but those with the most tokens.
    pub project_key: Option<String>,
    pub project_label: String,
    /// `None` for all the models but those with the most tokens.
    pub model: Option<String>,
    pub input: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub output: u64,
}

impl TokenFlow {
    pub(super) fn of(flow: &FlowParts, order: &TextOrder) -> Result<Self, StoreFailure> {
        let total = flow.parts.iter().map(tokens_of).fold(0, u64::saturating_add);
        // No sum of some of them is greater.
        if total > MAX_TOKENS {
            return Err(StoreFailure::corrupt("Token flow has too many tokens"));
        }
        let projects = greatest(&flow.parts, |part| &part.project_key, MAX_PROJECTS, order);
        let models = greatest(&flow.parts, |part| &part.model, MAX_MODELS, order);
        let mut links: IndexMap<[Option<&str>; 2], TokenFlowLink> = IndexMap::new();
        for part in flow.parts.iter().filter(|part| tokens_of(part) > 0) {
            let project = projects.get(part.project_key.as_str()).copied();
            let model = models.get(part.model.as_str()).copied();
            // The label is the one beside the first of the models that are told as one.
            let link = links.entry([project, model]).or_insert_with(|| TokenFlowLink {
                project_key: project.map(str::to_owned),
                project_label: project.map_or("Other projects", |_| &part.project_label).to_owned(),
                model: model.map(str::to_owned),
                input: 0,
                cache_read: 0,
                cache_write: 0,
                output: 0,
            });
            link.input += part.input;
            link.cache_read += part.cache_read;
            link.cache_write += part.cache_write;
            link.output += part.output;
        }
        let is_too_long = |([project, model], link): (&[Option<&str>; 2], &TokenFlowLink)| {
            let names = [*project, Some(&link.project_label), *model];
            names.into_iter().flatten().any(|name| is_longer(name, MAX_NAME_LENGTH))
        };
        if links.iter().any(is_too_long) {
            return Err(StoreFailure::corrupt("Token flow has a name that is too long"));
        }
        links.sort_by(|left, _, right, _| {
            // What is told as one stands where the application puts the word that it writes for nothing.
            let [left_project, left_model] = left.map(|name| name.unwrap_or("null"));
            let [right_project, right_model] = right.map(|name| name.unwrap_or("null"));
            order
                .compare(left_project, right_project)
                .then_with(|| order.compare(left_model, right_model))
        });
        Ok(Self {
            sessions: flow.sessions,
            partial_sessions: flow.partial_sessions,
            total,
            links: links.into_values().collect(),
        })
    }
}

fn tokens_of(part: &FlowPart) -> u64 {
    [part.input, part.cache_read, part.cache_write, part.output]
        .into_iter()
        .fold(0, u64::saturating_add)
}

/// The names with the most tokens, no more than `limit`. Of two with as many, the one that comes first for a reader.
fn greatest<'a>(
    parts: &'a [FlowPart],
    name_of: impl Fn(&'a FlowPart) -> &'a str,
    limit: usize,
    order: &TextOrder,
) -> HashSet<&'a str> {
    let mut sums: IndexMap<&str, u64> = IndexMap::new();
    for part in parts {
        *sums.entry(name_of(part)).or_default() += tokens_of(part);
    }
    sums.sort_by(|left, left_sum, right, right_sum| right_sum.cmp(left_sum).then_with(|| order.compare(left, right)));
    sums.into_keys().take(limit).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(project: &str, model: &str, tokens: u64) -> FlowPart {
        FlowPart {
            project_key: project.to_owned(),
            project_label: format!("{project} beside {model}"),
            model: model.to_owned(),
            input: tokens,
            cache_read: 0,
            cache_write: 0,
            output: 0,
        }
    }

    fn flow_of(parts: Vec<FlowPart>) -> Result<TokenFlow, StoreFailure> {
        let flow = FlowParts {
            sessions: 9,
            partial_sessions: 2,
            parts,
        };
        TokenFlow::of(&flow, &TextOrder::new().unwrap())
    }

    /// The project, its label, the model and the tokens of each link.
    fn told(flow: &TokenFlow) -> Vec<(Option<&str>, &str, Option<&str>, u64)> {
        let links = flow.links.iter();
        links
            .map(|link| {
                (
                    link.project_key.as_deref(),
                    link.project_label.as_str(),
                    link.model.as_deref(),
                    link.input,
                )
            })
            .collect()
    }

    #[test]
    fn what_has_few_tokens_is_told_as_one() {
        // Ten projects, of which the last two by name have as many tokens as two others, and fourteen models.
        let mut parts: Vec<FlowPart> = (0..10).map(|number| part(&format!("p{number}"), "m0", 100)).collect();
        parts.extend((1..14).map(|number| part("p0", &format!("m{number:02}"), 20 - number)));
        parts.push(part("p1", "m99", 0));
        let flow = flow_of(parts).unwrap();
        assert_eq!((flow.sessions, flow.partial_sessions, flow.total), (9, 2, 1169));
        let links = told(&flow);
        assert_eq!(links.len(), 8 + 1 + 11 + 1);
        assert_eq!(links[0], (None, "Other projects", Some("m0"), 200));
        assert_eq!(links[1], (Some("p0"), "p0 beside m0", Some("m0"), 100));
        // The models `m12` and `m13` have 8 and 7 tokens.
        assert_eq!(links[13], (Some("p0"), "p0 beside m12", None, 15));
        assert_eq!(links[14], (Some("p1"), "p1 beside m0", Some("m0"), 100));
    }

    #[test]
    fn no_more_tokens_are_told_than_a_number_holds() {
        assert_eq!(flow_of(vec![part("p", "m", MAX_TOKENS)]).unwrap().total, MAX_TOKENS);
        assert!(flow_of(vec![part("p", "m", MAX_TOKENS), part("q", "m", 1)]).is_err());
        assert!(flow_of(vec![part("p", "m", u64::MAX), part("q", "m", 1)]).is_err());
    }

    #[test]
    fn a_name_that_is_shown_has_a_limit() {
        let [longest, longer] = [MAX_NAME_LENGTH, MAX_NAME_LENGTH + 1].map(|length| "m".repeat(length));
        assert!(flow_of(vec![part("p", &longest, 1)]).is_err(), "its label is longer");
        let short_label = |model: &str, tokens| FlowPart {
            project_label: "p".to_owned(),
            ..part("p", model, tokens)
        };
        assert!(flow_of(vec![short_label(&longest, 1)]).is_ok());
        assert!(flow_of(vec![short_label(&longer, 1)]).is_err());
        assert!(flow_of(vec![short_label(&longer, 0)]).is_ok());
    }
}
