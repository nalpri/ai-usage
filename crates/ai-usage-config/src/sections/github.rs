//! How pull requests are read from GitHub. An unknown member makes the whole configuration unusable: a setting that
//! grants access must not be misread.

use crate::field::{Field, Parsed, read};
use crate::vocabulary::{is_blank, is_host_label, is_host_name, units};

const MAXIMUM_ENTRIES: usize = 32;
const MAXIMUM_USER_UNITS: usize = 256;
const MAXIMUM_BRANCH_UNITS: usize = 255;

/// Without the section, pull requests are read with the active account of `gh`.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct GithubSettings {
    pub accounts: Option<Vec<GithubAccount>>,
    pub enabled: Option<bool>,
    /// The host a remote is written with, and the GitHub host it stands for.
    pub host_aliases: Option<Vec<(String, String)>>,
    /// Branches that are never the work of one task, beside the usual ones.
    pub shared_branches: Option<Vec<String>>,
}

/// The login of `gh` whose stored token reads the pull requests of one owner of repositories on github.com.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GithubAccount {
    pub gh_user: String,
    pub owner: String,
}

pub(crate) fn parse(field: &Field<'_>) -> Parsed<GithubSettings> {
    let members = field.members()?;
    members.only(&["accounts", "enabled", "hostAliases", "sharedBranches"])?;
    Ok(GithubSettings {
        accounts: read(members.optional("accounts"), accounts)?,
        enabled: read(members.optional("enabled"), Field::flag)?,
        host_aliases: read(members.optional("hostAliases"), host_aliases)?,
        shared_branches: read(members.optional("sharedBranches"), |branches| {
            branches
                .items_up_to(MAXIMUM_ENTRIES)?
                .iter()
                .map(|branch| branch.text_that(|name| !is_blank(name) && units(name) <= MAXIMUM_BRANCH_UNITS))
                .collect()
        })?,
    })
}

fn accounts(field: &Field<'_>) -> Parsed<Vec<GithubAccount>> {
    field.items()?.iter().map(account).collect()
}

fn account(field: &Field<'_>) -> Parsed<GithubAccount> {
    let members = field.members()?;
    members.only(&["ghUser", "host", "owner"])?;
    members.required("host")?.text_that(|host| host == "github.com")?;
    Ok(GithubAccount {
        gh_user: members
            .required("ghUser")?
            .text_that(|user| !is_blank(user) && units(user) <= MAXIMUM_USER_UNITS)?,
        owner: members.required("owner")?.text_that(is_host_label)?,
    })
}

fn host_aliases(field: &Field<'_>) -> Parsed<Vec<(String, String)>> {
    let members = field.members()?;
    if members.len() > MAXIMUM_ENTRIES {
        return field.refused();
    }
    members
        .entries()
        .map(|(alias, host)| {
            if is_host_name(alias) {
                Ok((alias.to_owned(), host.text_that(is_host_name)?))
            } else {
                host.refused()
            }
        })
        .collect()
}
