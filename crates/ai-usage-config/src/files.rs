//! The configuration files. The home file belongs to the operator and is read tolerantly. The file of the installation
//! says less, and refuses what it does not know.

mod installation;

use std::path::{Path, PathBuf};
use std::time::Instant;

use ai_usage_domain::json_input::{self, ExactJson};
use ai_usage_domain::json_output;
use ai_usage_platform::clock::Clock;
use serde_json::{Map, Value};

use crate::config::Config;
use crate::error::{ConfigError, ConfigFault, Operation};
use crate::field::{InvalidField, Parsed};
use crate::lock::{ConfigLock, deadline, host_name};
use crate::machine::Machine;
use crate::paths::{PRIVATE_DIRECTORY, RuntimePaths, resolve_from, without_dots};
use crate::private_files;
use crate::update::{HomeDraft, UpdateError};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConfigFiles {
    home: PathBuf,
    installation: PathBuf,
}

impl ConfigFiles {
    pub fn new(home: &Path, installation: &Path) -> Self {
        Self {
            home: without_dots(home),
            installation: without_dots(installation),
        }
    }

    pub fn of(paths: &RuntimePaths) -> Self {
        Self::new(&paths.home, &paths.installation)
    }

    pub fn home_config(&self) -> PathBuf {
        self.private_file("config.json")
    }

    pub fn machine_file(&self) -> PathBuf {
        self.private_file("machine.json")
    }

    pub fn installation_config(&self) -> PathBuf {
        self.installation.join("ai-usage.config.json")
    }

    /// The module that configures an installation of the TypeScript application.
    fn installation_module(&self) -> PathBuf {
        self.installation.join("ai-usage.config.ts")
    }

    fn private_file(&self, name: &str) -> PathBuf {
        let mut path = self.home.clone();
        path.extend(PRIVATE_DIRECTORY);
        path.join(name)
    }

    /// The path a setting of `cursor` names. A relative one starts at the installation, wherever the program was started.
    pub fn resolve(&self, setting: &str) -> PathBuf {
        let path = Path::new(setting);
        if path.is_absolute() {
            path.to_path_buf()
        } else {
            resolve_from(&self.installation, path)
        }
    }

    /// What the operator configured in the home directory. Without a file, nothing is.
    pub fn read_home(&self) -> Result<Config, ConfigError> {
        let path = self.home_config();
        home_at(&path).map_err(|fault| ConfigError::new(Operation::ReadHome, &path, fault))
    }

    /// Changes the home file and answers what it says now. `change` sees the file as it is, and no other writer comes in
    /// before the new one is there, so a refusal of `change` may rest on what it saw. It must be quick: past a minute,
    /// another writer takes over and this one fails.
    ///
    /// What `change` leaves alone is written as it was. A file that cannot be used is refused and never replaced. This waits for another writer, for 15 s at most, so it
    /// belongs on a thread that may block.
    pub fn update_home<Refusal>(
        &self,
        clock: &Clock,
        change: impl FnOnce(&mut HomeDraft) -> Result<(), Refusal>,
    ) -> Result<Config, UpdateError<Refusal>> {
        let path = self.home_config();
        let failed = |fault| UpdateError::Config(ConfigError::new(Operation::UpdateHome, &path, fault));
        let lock = ConfigLock::acquire(&path, clock, deadline()).map_err(failed)?;
        let there = private_files::read_text(&path).map_err(failed)?;
        let mut draft = draft_of(there.as_deref().unwrap_or("{}"), &path).map_err(failed)?;
        change(&mut draft).map_err(UpdateError::Refused)?;
        let text = draft.into_text();
        let next = home_of(&text, &path).map_err(failed)?;
        lock.replace(&text).map_err(failed)?;
        Ok(next)
    }

    /// What the installation is configured to do. Without a file, nothing is. An installation that only has the module of
    /// the TypeScript application is refused: its settings would otherwise be lost without a word.
    pub fn read_installation(&self) -> Result<Config, ConfigError> {
        let path = self.installation_config();
        let refused = |fault| ConfigError::new(Operation::ReadInstallation, &path, fault);
        match private_files::read_shared_text(&path).map_err(refused)? {
            Some(text) => installation::parse(&text, &path).map_err(refused),
            None => {
                let module = self.installation_module();
                match private_files::metadata_of(&module).map_err(refused)? {
                    Some(_) => Err(refused(ConfigFault::NotExported(module))),
                    None => Ok(Config::default()),
                }
            }
        }
    }

    /// What the home and the installation say together, the installation with the last word.
    pub fn read_effective(&self) -> Result<Config, ConfigError> {
        let home = self.read_home()?;
        let installation = self.read_installation()?;
        Config::merge(home, installation).map_err(|field| {
            let path = self.installation_config();
            let fault = invalid(&path, field);
            ConfigError::new(Operation::ReadInstallation, &path, fault)
        })
    }

    /// The identity of this machine, or `None` before the engine gave it one.
    pub fn read_machine(&self) -> Result<Option<Machine>, ConfigError> {
        let path = self.machine_file();
        machine_at(&path).map_err(|fault| ConfigError::new(Operation::ReadMachine, &path, fault))
    }

    /// The identity of this machine, which gets one when it has none. Everything the machine records from then on carries
    /// it, so a file that holds something else is refused and never replaced.
    ///
    /// Processes that start together all get the same identity, whatever happens to the lock. This waits for another writer,
    /// for 15 s at most, so it belongs on a thread that may block.
    pub fn ensure_machine(&self, clock: &Clock) -> Result<Machine, ConfigError> {
        let path = self.machine_file();
        let ensured = ensure_machine_at(&path, clock, deadline());
        ensured.map_err(|fault| ConfigError::new(Operation::WriteMachine, &path, fault))
    }

    /// Gives another name to the machine the engine runs under, and answers what the file says now. A file that is damaged
    /// or holds another identity by now is refused and never replaced. One that is gone is written again. Waits as
    /// [`Self::ensure_machine`] does.
    pub fn rename_machine(&self, machine: &Machine, label: &str, clock: &Clock) -> Result<Machine, ConfigError> {
        let path = self.machine_file();
        rename_machine_at(&path, machine, label, clock)
            .map_err(|fault| ConfigError::new(Operation::WriteMachine, &path, fault))
    }
}

fn home_at(path: &Path) -> Result<Config, ConfigFault> {
    match private_files::read_text(path)? {
        Some(text) => home_of(&text, path),
        None => Ok(Config::default()),
    }
}

fn home_of(text: &str, path: &Path) -> Result<Config, ConfigFault> {
    parse_config(parse_document(text, path)?, path)
}

fn draft_of(text: &str, path: &Path) -> Result<HomeDraft, ConfigFault> {
    let current = home_of(text, path)?;
    let exact = ExactJson::read(text).map_err(|_| ConfigFault::NotJson)?;
    Ok(HomeDraft::new(current, exact))
}

fn rename_machine_at(path: &Path, machine: &Machine, label: &str, clock: &Clock) -> Result<Machine, ConfigFault> {
    let lock = ConfigLock::acquire(path, clock, deadline())?;
    let there = private_files::read_text(path)?;
    write_label(path, &lock, there.as_deref(), machine, label)
}

fn write_label(
    path: &Path,
    lock: &ConfigLock,
    there: Option<&str>,
    machine: &Machine,
    label: &str,
) -> Result<Machine, ConfigFault> {
    // Without a file, the identity in use is still the one of this machine.
    let in_use = text_of(machine.document());
    let current = there.unwrap_or(&in_use);
    if machine_of(current, path)?.id != machine.id {
        return Err(ConfigFault::OtherMachine(path.to_path_buf()));
    }
    let exact = ExactJson::read(current).map_err(|_| ConfigFault::MachineNotJson)?;
    let mut document = members_of(&exact);
    document.insert("label".to_owned(), exact.adopted(Value::from(label)));
    let text = exact.spelled(&text_of(&document)).into_owned();
    let renamed = machine_of(&text, path)?;
    if there.is_some() {
        lock.replace(&text)?;
    } else if !lock.create(&text)? {
        // Somebody published an identity since: it is the one of this machine now.
        let published = private_files::read_text(path)?;
        return write_label(path, lock, published.as_deref(), machine, label);
    }
    Ok(renamed)
}

fn ensure_machine_at(path: &Path, clock: &Clock, deadline: Instant) -> Result<Machine, ConfigFault> {
    loop {
        let lock = ConfigLock::acquire(path, clock, deadline)?;
        if let Some(machine) = machine_at(path)? {
            return Ok(machine);
        }
        match first_identity(path, &lock) {
            // Two that start together on a stale lock can take the new one for it. Nothing was written, so this starts over.
            Err(ConfigFault::LockLost(_)) if Instant::now() < deadline => {}
            ensured => return ensured,
        }
    }
}

/// A new identity, or the one that somebody else published meanwhile: a writer that was held up for longer than its lock
/// lasts must not take back an identity that is in use.
fn first_identity(path: &Path, lock: &ConfigLock) -> Result<Machine, ConfigFault> {
    let machine = Machine::new(&host_name());
    if lock.create(&text_of(machine.document()))? {
        return Ok(machine);
    }
    machine_at(path)?.ok_or_else(|| ConfigFault::Changed {
        path: path.to_path_buf(),
        moment: "read",
    })
}

fn machine_at(path: &Path) -> Result<Option<Machine>, ConfigFault> {
    private_files::read_text(path)?
        .map(|text| machine_of(&text, path))
        .transpose()
}

fn machine_of(text: &str, path: &Path) -> Result<Machine, ConfigFault> {
    let document = json_input::from_str(text).map_err(|_| ConfigFault::MachineNotJson)?;
    let parsed = object(document).and_then(Machine::parse);
    parsed.map_err(|InvalidField(field)| ConfigFault::InvalidMachine {
        path: path.to_path_buf(),
        field,
    })
}

/// The members of a document that is written again.
pub(crate) fn members_of(document: &ExactJson) -> Map<String, Value> {
    document.value().as_object().cloned().unwrap_or_default()
}

/// The text of a file that people also edit.
pub(crate) fn text_of(document: &Map<String, Value>) -> String {
    let mut text = json_output::pretty(document);
    text.push('\n');
    text
}

fn parse_config(document: Map<String, Value>, path: &Path) -> Result<Config, ConfigFault> {
    Config::parse(document).map_err(|field| invalid(path, field))
}

fn parse_document(text: &str, path: &Path) -> Result<Map<String, Value>, ConfigFault> {
    // The error of the parser quotes the text, so it goes no further.
    let document = json_input::from_str(text).map_err(|_| ConfigFault::NotJson)?;
    object(document).map_err(|field| invalid(path, field))
}

fn object(value: Value) -> Parsed<Map<String, Value>> {
    let is_number = json_input::is_out_of_range(&value);
    if let Value::Object(members) = value
        && !is_number
    {
        Ok(members)
    } else {
        Err(InvalidField(String::new()))
    }
}

fn invalid(path: &Path, InvalidField(field): InvalidField) -> ConfigFault {
    ConfigFault::Invalid {
        path: path.to_path_buf(),
        field,
    }
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::*;

    #[test]
    fn an_identity_that_somebody_published_meanwhile_is_the_one() {
        let home = TempDir::new().unwrap();
        let path = ConfigFiles::new(home.path(), home.path()).machine_file();
        let lock = ConfigLock::acquire(&path, &Clock::from_environment().unwrap(), deadline()).unwrap();
        assert_eq!(machine_at(&path).unwrap(), None);
        let text = r#"{"id":"machine-1","label":"Desk"}"#;
        std::fs::write(&path, text).unwrap();
        assert_eq!(first_identity(&path, &lock).unwrap().id, "machine-1");
        // The engine that renames has lost its file, and another writer made one.
        let in_use = Machine::new("Engine");
        let refused = write_label(&path, &lock, None, &in_use, "Desk").unwrap_err();
        assert!(matches!(refused, ConfigFault::OtherMachine(_)), "{refused}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        // The same identity takes the name.
        let same = machine_at(&path).unwrap().unwrap();
        assert_eq!(
            write_label(&path, &lock, None, &same, "Office").unwrap().label,
            "Office"
        );
        assert_eq!(machine_at(&path).unwrap().unwrap().label, "Office");
    }
}
