//! Candidate tasks for explicit directories. A recorded branch can suggest a task, never attach a Session to it.
use super::{
    BRANCH_SESSION, Connection, Instant, PULL_REQUESTS, ROOT_ROLES, Record, StoreError, StoreFailure, StoreSnapshot,
    TimeZone, columns, each_in, invalid, is_not_detached, json_list, link_of, params, project, read, task_and_members,
    thread_of,
};
use crate::text_order::TextOrder;
use crate::work::sessions::attention::Selection;
use ai_usage_domain::work_link::is_branch_name;
use ai_usage_domain::work_thread::{MAX_COMBINED, MAX_LINKS, ThreadLink, WorkThread};
use rusqlite::OptionalExtension as _;
use std::collections::HashSet;

pub const MAX_TASKS: usize = 5;
const MAX_EVIDENCE: usize = 3;
const SHOWN_LINKS: usize = 20;

pub struct Candidates {
    pub built: bool,
    pub built_at: Option<Instant>,
    pub resolutions: Vec<Resolution>,
    pub tasks: Vec<Task>,
    pub omitted: usize,
}
pub struct Resolution {
    pub observed: Option<Branch>,
    pub narrowed: bool,
    pub reason: Option<&'static str>,
    pub ids: Vec<String>,
    pub omitted: usize,
}
pub struct Branch {
    pub branch: Option<String>,
    pub at: Instant,
    pub outcome: String,
}
pub struct Task {
    pub thread: WorkThread,
    pub links: Vec<ThreadLink>,
    pub links_omitted: usize,
    pub evidence: Vec<Evidence>,
    pub evidence_omitted: usize,
}
pub struct Evidence {
    pub index: usize,
    pub key: String,
    pub latest: Option<Instant>,
    pub count: u64,
}

fn observed(
    db: &Connection,
    machine: Option<&str>,
    path: &str,
    zone: &TimeZone,
) -> Result<Option<Branch>, StoreFailure> {
    let sql = "SELECT observed_at, outcome, branch FROM checkout_status_observations
             WHERE machine_id=? AND checkout_path=? ORDER BY observed_at DESC, id DESC LIMIT 1";
    let row = db.query_row(sql, params![machine, path], columns).optional()?;
    row.map(|c| {
        let r = Record::of(&c, zone);
        Ok(Branch {
            branch: r.maybe_text("branch", 4096).ok_or_else(|| invalid("checkout branch"))?,
            at: r
                .instant("observed_at")
                .ok_or_else(|| invalid("checkout observation"))?,
            outcome: r
                .text("outcome", usize::MAX)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| invalid("checkout outcome"))?,
        })
    })
    .transpose()
}

const SCOPE: &str = "sb.machine_id=?1 AND substr(sb.source_path,1,1)='/' AND
 (rtrim(sb.source_path,'/')=scope.path OR substr(rtrim(sb.source_path,'/'),1,length(scope.path)+1)=scope.path||'/')";
const BRANCH: &str = "substr(sb.link_key,instr(sb.link_key,'@')+1)";

fn reason(
    db: &Connection,
    machine: Option<&str>,
    built: bool,
    path: &str,
    branch: Option<&str>,
    supplied: bool,
) -> Result<Option<&'static str>, StoreFailure> {
    if machine.is_none() {
        return Ok(Some("local-machine-unknown"));
    }
    if !built {
        return Ok(Some("no-branch-evidence"));
    }
    let sql = format!(
        "SELECT count(*),count(*) FILTER(WHERE {BRANCH}=?3)
         FROM work_session_branches sb CROSS JOIN (SELECT ?2 AS path) scope
         WHERE {SCOPE} AND sb.role IN {ROOT_ROLES}"
    );
    let (all, matching): (usize, usize) =
        db.query_row(&sql, params![machine, path, branch], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(if all == 0 {
        Some("no-branch-evidence")
    } else if branch.is_some() && matching == 0 {
        Some(if supplied {
            "supplied-branch-not-recorded"
        } else {
            "observed-branch-not-recorded"
        })
    } else {
        None
    })
}

fn task(db: &Connection, id: &str, zone: &TimeZone) -> Result<Task, StoreFailure> {
    let sql = format!(
        "WITH {PULL_REQUESTS} SELECT t.*,{} AS effective_project FROM work_threads t WHERE t.thread_id=?",
        project()
    );
    let thread = thread_of(&db.query_row(&sql, [id], columns)?, zone)?;
    let sql = format!(
        "SELECT l.* FROM work_threads t JOIN work_thread_links l ON l.thread_id IN {}
         WHERE t.thread_id=? AND l.detached_at IS NULL
         ORDER BY l.thread_id=t.thread_id DESC,l.created_at,l.link_id LIMIT ?",
        task_and_members("t")
    );
    let max = MAX_COMBINED * MAX_LINKS;
    let mut links = each_in(db, &sql, params![id, max + 1], zone, link_of)?;
    if links.len() > max {
        return Err(invalid("links"));
    }
    let mut seen = HashSet::new();
    links.retain(|l| seen.insert((l.kind, l.key.clone())));
    let links_omitted = links.len().saturating_sub(SHOWN_LINKS);
    links.truncate(SHOWN_LINKS);
    Ok(Task {
        thread,
        links,
        links_omitted,
        evidence: vec![],
        evidence_omitted: 0,
    })
}

pub fn candidates(
    snapshot: &StoreSnapshot,
    machine: Option<&str>,
    paths: &[String],
    branches: &[String],
    zone: &TimeZone,
) -> Result<Candidates, StoreError> {
    read(snapshot, "queryWorkThreadCheckoutCandidates", |db| {
        if !Selection::Checkouts(paths).valid()
            || paths.iter().collect::<HashSet<_>>().len() != paths.len()
            || (!branches.is_empty() && branches.len() != paths.len())
            || branches.iter().any(|b| !is_branch_name(b))
            || machine == Some("")
        {
            return Err(StoreFailure::stated(
                crate::StoreErrorReason::InvalidInput,
                "Invalid checkout candidate scope",
            ));
        }
        let build = db
            .query_row(
                "SELECT built_at FROM work_session_branch_builds ORDER BY built_at DESC LIMIT 1",
                [],
                columns,
            )
            .optional()?;
        let built_at = build
            .as_ref()
            .map(|c| {
                Record::of(c, zone)
                    .maybe("built_at", Record::instant)
                    .ok_or_else(|| invalid("branch index build"))
            })
            .transpose()?
            .flatten();
        let built = build.is_some();
        let mut resolutions = vec![];
        let mut scope = vec![];
        for (i, path) in paths.iter().enumerate() {
            let observed = observed(db, machine, path, zone)?;
            let supplied = branches.get(i).map(String::as_str);
            let branch = supplied.or_else(|| observed.as_ref().filter(|o| o.outcome == "observed")?.branch.as_deref());
            let path = path.trim_end_matches('/');
            let reason = reason(db, machine, built, path, branch, supplied.is_some())?;
            if reason.is_none() {
                scope.push((i, path, branch.map(str::to_owned)));
            }
            resolutions.push(Resolution {
                narrowed: branch.is_some(),
                observed,
                reason,
                ids: vec![],
                omitted: 0,
            });
        }
        let mut result = Candidates {
            built,
            built_at,
            resolutions,
            tasks: vec![],
            omitted: 0,
        };
        if scope.is_empty() {
            return Ok(result);
        }
        let scope = json_list(&scope)?;
        let sql = format!(
            "WITH scope AS (
               SELECT json_extract(value,'$[0]') AS idx, json_extract(value,'$[1]') AS path,
                      json_extract(value,'$[2]') AS branch FROM json_each(?2)
             )
             SELECT t.thread_id, t.follow_state, scope.idx, sb.link_key, MAX(sb.started_at) AS latest,
                    COUNT(DISTINCT sb.harness||'/'||sb.session_id) AS sessions
             FROM scope JOIN work_session_branches sb ON {SCOPE} AND sb.role IN {ROOT_ROLES}
             JOIN work_thread_links l ON l.kind='branch' AND l.detached_at IS NULL AND l.link_key=sb.link_key
             LEFT JOIN work_thread_combinations kept ON kept.member_thread_id=l.thread_id AND kept.separated_at IS NULL
             JOIN work_threads t ON t.thread_id=coalesce(kept.kept_thread_id,l.thread_id) AND t.machine_id=sb.machine_id
             WHERE (scope.branch IS NULL OR {BRANCH}=scope.branch) AND {}
             GROUP BY t.thread_id,scope.idx,sb.link_key ORDER BY t.thread_id",
            is_not_detached("t", BRANCH_SESSION)
        );
        // Stream one task at a time. Even a date beyond the page must be read before ranking the task.
        let mut query = db.prepare(&sql)?;
        let mut rows = query.query(params![machine, scope])?;
        let order = TextOrder::new()?;
        let mut by_path: Vec<Page> = paths.iter().map(|_| Page::default()).collect();
        let mut all = Page::default();
        let mut current: Option<Candidate> = None;
        while let Some(row) = rows.next()? {
            let id: String = row.get("thread_id")?;
            if current.as_ref().is_some_and(|c| c.id != id)
                && let Some(previous) = current.take()
            {
                previous.rank(&mut all, &mut by_path, &order);
            }
            let done = row.get::<_, String>("follow_state")? == "done";
            let candidate = current.get_or_insert_with(|| Candidate {
                id,
                done,
                dates: vec![None; paths.len()],
                evidence: vec![],
                omitted: 0,
            });
            let c = columns(row)?;
            let latest = Record::of(&c, zone)
                .maybe("latest", Record::instant)
                .ok_or_else(|| invalid("branch session start"))?;
            let index: usize = row.get("idx")?;
            candidate.dates[index] = Some(candidate.dates[index].flatten().max(latest));
            candidate.evidence.push(Evidence {
                index,
                key: row.get("link_key")?,
                latest,
                count: row.get("sessions")?,
            });
            candidate.evidence.sort_by(|a, b| {
                b.latest
                    .cmp(&a.latest)
                    .then_with(|| order.compare(&paths[a.index], &paths[b.index]))
                    .then_with(|| order.compare(&a.key, &b.key))
            });
            if candidate.evidence.len() > MAX_EVIDENCE {
                candidate.evidence.pop();
                candidate.omitted += 1;
            }
        }
        if let Some(last) = current {
            last.rank(&mut all, &mut by_path, &order);
        }
        for (page, resolution) in by_path.into_iter().zip(&mut result.resolutions) {
            resolution.omitted = page.omitted;
            resolution.ids = page.items.into_iter().map(|r| r.id).collect();
            if resolution.ids.is_empty() && resolution.reason.is_none() {
                resolution.reason = Some("no-thread-holds-branch");
            }
        }
        result.omitted = all.omitted;
        for ranked in all.items {
            let mut item = task(db, &ranked.id, zone)?;
            item.evidence = ranked.evidence;
            item.evidence_omitted = ranked.omitted;
            result.tasks.push(item);
        }
        Ok(result)
    })
}

struct Candidate {
    id: String,
    done: bool,
    /// Absent evidence differs from a recorded Session whose start is unknown.
    dates: Vec<Option<Option<Instant>>>,
    evidence: Vec<Evidence>,
    omitted: usize,
}

impl Candidate {
    fn rank(self, all: &mut Page, by_path: &mut [Page], order: &TextOrder) {
        let mut latest = None;
        for (date, page) in self.dates.into_iter().zip(by_path) {
            if let Some(at) = date {
                latest = latest.max(at);
                page.add(
                    Ranked {
                        id: self.id.clone(),
                        done: self.done,
                        latest: at,
                        evidence: vec![],
                        omitted: 0,
                    },
                    order,
                );
            }
        }
        all.add(
            Ranked {
                id: self.id,
                done: self.done,
                latest,
                evidence: self.evidence,
                omitted: self.omitted,
            },
            order,
        );
    }
}

struct Ranked {
    id: String,
    done: bool,
    latest: Option<Instant>,
    evidence: Vec<Evidence>,
    omitted: usize,
}

#[derive(Default)]
struct Page {
    items: Vec<Ranked>,
    omitted: usize,
}

impl Page {
    fn add(&mut self, entry: Ranked, order: &TextOrder) {
        self.items.push(entry);
        self.items.sort_by(|a, b| {
            a.done
                .cmp(&b.done)
                .then_with(|| b.latest.cmp(&a.latest))
                .then_with(|| order.compare(&a.id, &b.id))
        });
        if self.items.len() > MAX_TASKS {
            self.items.pop();
            self.omitted += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Instant, MAX_TASKS, Page, Ranked, TextOrder};
    #[test]
    fn open_candidates_rank_before_done_and_the_page_counts_the_rest() {
        let order = TextOrder::new().unwrap();
        let mut page = Page::default();
        for i in 0..8 {
            page.add(
                Ranked {
                    id: i.to_string(),
                    done: i >= 6,
                    latest: Instant::from_ms(i),
                    evidence: vec![],
                    omitted: 0,
                },
                &order,
            );
        }
        assert_eq!(page.items.len(), MAX_TASKS);
        assert_eq!(page.omitted, 3);
        assert_eq!(
            page.items.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            ["5", "4", "3", "2", "1"]
        );
    }
}
