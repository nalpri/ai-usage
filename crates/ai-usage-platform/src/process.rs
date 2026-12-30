//! Child processes that cannot outlast, outgrow or outlive what they were started for.
//!
//! There is no shell, so arguments are never read a second time. A child gets the environment it is given and nothing
//! else. It leads a process group of its own, and the whole group ends with it: whoever waits for a child here gets it
//! back stopped and reaped, and a caller that goes away without waiting leaves a killed group. A descendant that opens a
//! session of its own leaves the group and is out of reach.
//! ([`session`] is for a child that gets one from here, and leads the group in it.)
//!
//! The other side of a group of its own is that a terminal does not reach it, neither with Ctrl-C nor when it is closed. A
//! program that is ended by a signal runs none of this either, so it has to take `SIGHUP`, `SIGINT` and `SIGTERM`, cancel
//! what it waits for and then end.
//!
//! [`bounded`] runs a program to its end and reads its output. [`interactive`] talks with one in lines. Both are made of a
//! [`group`], for a caller that has something else to do with its child. [`owner`] tells whether the process that left a
//! file is still there.

pub mod bounded;
pub mod environment;
pub mod group;
pub mod interactive;
pub mod owner;
pub mod session;

use std::path::PathBuf;

use environment::Environment;

/// What to start.
#[derive(Clone, Debug)]
pub struct ProcessCommand {
    /// The file itself: [`Environment::find`] finds it.
    pub program: PathBuf,
    pub arguments: Vec<String>,
    /// `None` to start it where this process is.
    pub directory: Option<PathBuf>,
    /// All that the child gets.
    pub environment: Environment,
}

/// Why a child gave no result. Nothing it wrote is in here: it can name tokens, paths and people.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum ProcessError {
    #[error("the program could not be started")]
    Unavailable,
    /// Its file is there: it may be empty, cut off, for another machine, or still being written.
    #[error("the system does not run the program")]
    Refused,
    #[error("the program did not finish in time")]
    TimedOut,
    #[error("the program wrote more than it may")]
    OutputLimit,
    #[error("the program was ended by a signal")]
    Signalled,
    /// It ended, and a descendant holds its output open. What was read may be a part.
    #[error("the program ended and left its output open")]
    OutputHeld,
    #[error("the output of the program is no UTF-8 text")]
    Undecodable,
    /// It ended, or closed its input or output, in the middle of a conversation.
    #[error("the program ended the conversation")]
    Closed,
    #[error("the program was stopped because nobody waits for it any more")]
    Cancelled,
}
