//! Codex exec writes its own last-message file. The schema alone comes from the engine.

use ai_usage_domain::{executor::ExecutorHarness, json_output::stringify, text::trimmed};
use ai_usage_platform::process::ProcessCommand;
use rustix::{fs::OFlags, io::Errno};
use std::{
    fs::{self, OpenOptions},
    io::{self, Read as _, Write as _},
    os::unix::fs::OpenOptionsExt as _,
    path::{Path, PathBuf},
};

use super::super::{SpawnFailure, codex::refuse_project_config};
use super::{
    Failure, LaunchError, Spec, common, scan,
    stream::{MAX_BYTES, bound},
};

const REQUIRED: [&str; 10] = [
    "--cd",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "--ignore-rules",
    "--sandbox",
    "--config",
    "--disable",
    "--json",
    "--color",
    "--output-last-message",
];

fn unqualified(message: impl Into<String>) -> LaunchError {
    LaunchError::new(ExecutorHarness::Codex, Failure::CliUnqualified, message)
}

fn refused(message: impl Into<String>) -> LaunchError {
    LaunchError::new(ExecutorHarness::Codex, Failure::SpawnFailed, message)
}

fn check_checkout(path: &Path) -> Result<(), LaunchError> {
    refuse_project_config(path).map_err(|_| LaunchError::new(ExecutorHarness::Codex, Failure::ProjectConfigPresent,
        "the checkout carries .codex/config.toml, which Codex would load beneath the read-only overrides; remove or rename it before delegating to Codex"))
}

/// What can be told before the client is looked for.
pub(super) fn check(spec: &Spec) -> Result<(), LaunchError> {
    if !spec.private_directory.is_absolute() {
        return Err(refused("the private directory must be an absolute path"));
    }
    if let Some(effort) = &spec.effort
        && (!(1..=32).contains(&effort.len())
            || !effort
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')))
    {
        return Err(refused("the effort must be a short token (letters, digits, - or _)"));
    }
    Ok(())
}

pub(super) async fn prepare(command: &mut ProcessCommand, spec: &Spec) -> Result<(String, Files), LaunchError> {
    check_checkout(&spec.checkout)?;
    let request = spec.limits.request;
    let version = common::probe(command, "--version", 256 * 1024, request)
        .await
        .map_err(|e| unqualified(format!("codex --version {e}; the CLI cannot be qualified")))?;
    let version = common::version_match(&version)
        .ok_or_else(|| unqualified("codex --version did not answer a version number"))?
        .as_str();
    let help = common::probe_args(command, &["exec", "--help"], 256 * 1024, request)
        .await
        .map_err(|e| unqualified(format!("codex exec --help {e}; the CLI cannot be qualified")))?;
    let mut required = REQUIRED.to_vec();
    if spec.model.is_some() {
        required.push("--model");
    }
    if spec.output_schema.is_some() {
        required.push("--output-schema");
    }
    let missing = common::missing(&help, &required);
    if !missing.is_empty() {
        return Err(unqualified(format!(
            "codex {version} exec does not offer {}; a read-only review needs every one of them",
            missing.join(", ")
        )));
    }
    check_checkout(&spec.checkout)?;
    let files = Files::create(spec)?;
    command.arguments = arguments(spec, &files)?;
    Ok((version.to_owned(), files))
}

fn arguments(spec: &Spec, files: &Files) -> Result<Vec<String>, LaunchError> {
    let path = |p: &Path| {
        p.to_str()
            .map(str::to_owned)
            .ok_or_else(|| refused("the path must be UTF-8"))
    };
    let mut args = vec!["exec".into(), "-C".into(), path(&spec.checkout)?];
    args.extend(
        [
            "--skip-git-repo-check",
            "--ignore-user-config",
            "--ignore-rules",
            "-s",
            "read-only",
            "-c",
            r#"approval_policy="never""#,
            "-c",
            "mcp_servers={}",
            "-c",
            r#"web_search="disabled""#,
            "-c",
            "hide_agent_reasoning=true",
            "-c",
            "project_doc_max_bytes=0",
            "--disable",
            "hooks",
            "--disable",
            "multi_agent",
        ]
        .map(str::to_owned),
    );
    if let Some(model) = &spec.model {
        args.extend(["-m".into(), model.clone()]);
    }
    if let Some(effort) = &spec.effort {
        args.extend(["-c".into(), format!(r#"model_reasoning_effort="{effort}""#)]);
    }
    args.extend(["--json", "--color", "never", "-o"].map(str::to_owned));
    args.push(path(&files.output)?);
    if let Some(schema) = &files.schema {
        args.extend(["--output-schema".into(), path(schema)?]);
    }
    args.push("-".into());
    Ok(args)
}

pub(super) struct Files {
    output: PathBuf,
    schema: Option<PathBuf>,
}

fn schema_error(error: &io::Error) -> LaunchError {
    let errno = Errno::from_io_error(error);
    let code = match errno {
        Some(Errno::EXIST) => "EEXIST",
        Some(Errno::NOSPC) => "ENOSPC",
        Some(Errno::ROFS) => "EROFS",
        _ => SpawnFailure(errno).code().unwrap_or("unknown error"),
    };
    refused(format!(
        "the output schema could not be written to the private directory: {code}"
    ))
}

impl Files {
    fn create(spec: &Spec) -> Result<Self, LaunchError> {
        let token = scan::delegation_token(&spec.launch_marker);
        let output = spec.private_directory.join(format!("{token}.last-message.txt"));
        // A stale file could supply somebody else's answer, or redirect the client's write.
        if output.symlink_metadata().is_ok() {
            return Err(refused("the private output path is not available"));
        }
        let mut files = Self { output, schema: None };
        if let Some(schema) = &spec.output_schema {
            let path = spec.private_directory.join(format!("{token}.schema.json"));
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&path)
                .map_err(|e| schema_error(&e))?;
            files.schema = Some(path);
            file.write_all(stringify(schema).as_bytes())
                .map_err(|e| schema_error(&e))?;
        }
        Ok(files)
    }

    pub(super) fn last_message(&self) -> Option<String> {
        // Never follow a link or wait on a pipe left by the worker.
        let flags = i32::try_from((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits()).ok()?;
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(flags)
            .open(&self.output)
            .ok()?;
        if !file.metadata().ok()?.is_file() {
            return None;
        }
        let mut bytes = Vec::new();
        file.take(u64::try_from(MAX_BYTES + 4).ok()?)
            .read_to_end(&mut bytes)
            .ok()?;
        let text = String::from_utf8_lossy(&bytes);
        let text = bound(text.strip_prefix('\u{feff}').unwrap_or(&text));
        (!trimmed(text).is_empty()).then(|| text.to_owned())
    }
}

impl Drop for Files {
    fn drop(&mut self) {
        let _removed = fs::remove_file(&self.output);
        if let Some(path) = &self.schema {
            let _removed = fs::remove_file(path);
        }
    }
}
