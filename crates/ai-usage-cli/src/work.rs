//! `work context` resolves the paths supplied by the operator without inspecting a checkout.
mod render;
use crate::arguments::{ArgumentError, number, value_of};
use crate::error::{CliError, OutputError};
use crate::output::{self, Output};
use crate::program::Program;
use ai_usage_config::paths::resolve_from;
use ai_usage_work::context::{self, Scope};
use ai_usage_work::issues::Here;
use std::path::Path;

#[derive(Debug, PartialEq)]
pub(crate) struct WorkArguments {
    checkouts: Vec<String>,
    branches: Vec<String>,
    label: Option<String>,
    days: Option<i64>,
    json: bool,
}

impl WorkArguments {
    pub(crate) fn parse(options: &[String]) -> Result<Self, ArgumentError> {
        let mut rest = options.iter().map(String::as_str);
        let name = rest.next().unwrap_or_default();
        if name != "context" {
            return Err(ArgumentError(
                format!("Unknown work subcommand: {name}").trim_end().into(),
            ));
        }
        let (mut checkouts, mut branches, mut labels) = (Vec::new(), Vec::new(), Vec::new());
        let (mut days, mut json) = (None, false);
        while let Some(option) = rest.next() {
            match option {
                "--checkout" => checkouts.push(value_of(option, rest.next())?.to_owned()),
                "--branch" => branches.push(value_of(option, rest.next())?.to_owned()),
                "--project-label" => labels.push(value_of(option, rest.next())?.to_owned()),
                "--since-days" => {
                    let value = number(value_of(option, rest.next())?)
                        .filter(|n| n.fract() == 0.0 && (1.0..=3650.0).contains(n))
                        .ok_or_else(|| ArgumentError("--since-days must be an integer from 1 to 3650".into()))?;
                    #[expect(clippy::cast_possible_truncation, reason = "whole days from 1 to 3650")]
                    let whole = value as i64;
                    days = Some(whole);
                }
                "--json" => json = true,
                _ => return Err(ArgumentError(format!("Unknown option for work context: {option}"))),
            }
        }
        if !matches!((checkouts.len(), labels.len()), (0, 1) | (1..=10, 0)) {
            return Err(ArgumentError(
                "work context expects exactly one of --checkout or --project-label".into(),
            ));
        }
        if !branches.is_empty() && branches.len() != checkouts.len() {
            return Err(ArgumentError(
                "work context expects one --branch per --checkout, in the same order, or none".into(),
            ));
        }
        Ok(Self {
            checkouts,
            branches,
            label: labels.pop(),
            days,
            json,
        })
    }

    fn scope(mut self, directory: &Path) -> Scope {
        if let Some(project_label) = self.label {
            return Scope::ProjectLabel { project_label };
        }
        let resolve = |path: &String| resolve_from(directory, Path::new(path)).to_string_lossy().into_owned();
        if let [path] = self.checkouts.as_slice() {
            return Scope::Checkout {
                checkout_path: resolve(path),
                branch: self.branches.pop(),
            };
        }
        Scope::Checkouts {
            checkout_paths: self.checkouts.iter().map(resolve).collect(),
            branches: (!self.branches.is_empty()).then_some(self.branches),
        }
    }
}

impl Program<'_> {
    pub(crate) async fn work(&self, args: WorkArguments, output: &Output) -> Result<(), CliError> {
        let (json, days) = (args.json, args.days);
        let scope = args.scope(&self.paths.working_directory);
        let (zone, path, clock, cancelled) = (
            self.zone.clone(),
            self.paths.database.clone(),
            self.clock,
            self.cancelled.clone(),
        );
        let text = self
            .unless_cancelled(move || {
                let here = Here {
                    machine: None,
                    zone: &zone,
                };
                let read = context::read_until(&path, &scope, here, clock.now().into(), days, move || {
                    cancelled.is_cancelled()
                });
                if read["kind"] != "success" {
                    return Err(CliError::Work(crate::fields::text(&read["failure"]["message"]).into()));
                }
                let value = &read["value"];
                if json {
                    Ok(output::json(value).map_err(OutputError::from)?)
                } else {
                    Ok(render::text(value))
                }
            })
            .await
            .map_err(|error| {
                error.or_if_interrupted(CliError::Work("The Work context read was cancelled.".to_owned()))
            })?;
        output.deliver(text + "\n").await.map_err(OutputError::from)?;
        Ok(())
    }
}
