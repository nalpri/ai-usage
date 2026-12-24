//! How issues are read from Jira. An unknown member makes the whole configuration unusable (ADR 0054).

use crate::field::{Field, Parsed, read};
use crate::vocabulary::{is_blank, is_host_name, units};

const MAXIMUM_STATUSES: usize = 32;
const MAXIMUM_STATUS_UNITS: usize = 128;
const MAXIMUM_SITE_UNITS: usize = 256;

/// Without the section, issues are read with the session of `acli`.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct JiraSettings {
    pub enabled: Option<bool>,
    /// The statuses in which an issue is the next step of somebody else once its pull requests are merged.
    pub handed_off_statuses: Option<Vec<String>>,
    /// The site the issue keys belong to, for the record. The command line of Atlassian is not told.
    pub site: Option<String>,
}

pub(crate) fn parse(field: &Field<'_>) -> Parsed<JiraSettings> {
    let members = field.members()?;
    members.only(&["enabled", "handedOffStatuses", "site"])?;
    Ok(JiraSettings {
        enabled: read(members.optional("enabled"), Field::flag)?,
        handed_off_statuses: read(members.optional("handedOffStatuses"), |statuses| {
            statuses
                .items_up_to(MAXIMUM_STATUSES)?
                .iter()
                .map(|status| status.text_that(|name| !is_blank(name) && units(name) <= MAXIMUM_STATUS_UNITS))
                .collect()
        })?,
        site: read(members.optional("site"), |site| {
            site.text_that(|name| is_host_name(name) && name.contains('.') && units(name) <= MAXIMUM_SITE_UNITS)
        })?,
    })
}
