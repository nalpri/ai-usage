//! Which machine this store is of.

use crate::quota_observation::instant_ms;
use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};

/// The identity that the engine gave this machine, as it published it last.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalMachine {
    pub id: String,
    pub label: String,
}

/// Fails with [`StoreErrorReason::MachineUnavailable`] when no engine published it yet.
pub fn local_machine(snapshot: &StoreSnapshot) -> Result<LocalMachine, StoreError> {
    snapshot.read("queryUsageLocalMachine", |connection| {
        let mut statement = connection.prepare(
            "SELECT
               machine_id,
               machine_label,
               updated_at,
               typeof(machine_id) = 'text' AND typeof(machine_label) = 'text' AND typeof(updated_at) = 'text'
             FROM usage_local_machine
             WHERE singleton = 1",
        )?;
        let mut rows = statement.query([])?;
        let Some(row) = rows.next()? else {
            return Err(StoreFailure::stated(
                StoreErrorReason::MachineUnavailable,
                "The usage engine has not published its local machine identity.",
            ));
        };
        let invalid = || StoreFailure::corrupt("The local machine projection is invalid.");
        if !row.get::<_, bool>(3)? {
            return Err(invalid());
        }
        let text = |column: usize| -> Result<String, StoreFailure> {
            let bytes = row.get_ref(column)?.as_bytes().map_err(|_| invalid())?;
            Ok(String::from_utf8_lossy(bytes).into_owned())
        };
        let (id, label, updated_at) = (text(0)?, text(1)?, text(2)?);
        if id.is_empty() || instant_ms(&updated_at).is_none() {
            return Err(invalid());
        }
        Ok(LocalMachine { id, label })
    })
}
