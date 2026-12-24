//! The configuration files. The home file belongs to the operator and is read tolerantly. The file of the installation
//! says less, and refuses what it does not know.

mod installation;

use std::path::{Path, PathBuf};

use ai_usage_domain::json_input;
use serde_json::{Map, Value};

use crate::config::Config;
use crate::error::{ConfigError, ConfigFault, Operation};
use crate::field::{InvalidField, Parsed};
use crate::machine::Machine;
use crate::paths::{PRIVATE_DIRECTORY, RuntimePaths, resolve_from, without_dots};
use crate::private_files;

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
        let refused = |fault| ConfigError::new(Operation::ReadHome, &path, fault);
        match private_files::read_text(&path).map_err(refused)? {
            Some(text) => parse_document(&text, &path)
                .and_then(|document| parse_config(document, &path))
                .map_err(refused),
            None => Ok(Config::default()),
        }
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
        let refused = |fault| ConfigError::new(Operation::ReadMachine, &path, fault);
        let Some(text) = private_files::read_text(&path).map_err(refused)? else {
            return Ok(None);
        };
        let document = json_input::from_str(&text).map_err(|_| refused(ConfigFault::MachineNotJson))?;
        let parsed = object(document).and_then(Machine::parse);
        parsed.map(Some).map_err(|InvalidField(field)| {
            refused(ConfigFault::InvalidMachine {
                path: path.clone(),
                field,
            })
        })
    }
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
