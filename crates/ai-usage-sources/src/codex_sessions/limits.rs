//! The limits that the active rollouts hold. The Rust counterpart of
//! `packages/local-collectors/src/codex-quota-history.ts`.
//!
//! A pass reads a little and tells how far it came in each file, so that the next one goes on there. The places are kept by
//! the store, together with what was read up to them, and both applications write them in the same form.

use std::collections::HashMap;
use std::fs::Metadata;
use std::io::{Read as _, Seek as _, SeekFrom};
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};

use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::quota::codex_rollout::RolloutLimits;
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

use super::fields::count;
use super::files::{is_archive, list_active, stem_of_path};
use super::{Budget, CodexPlaces};
use crate::input::{HistoryError, HistoryFault, OpenFile, go_on, modified_ms, regular};
use crate::jsonl::read_records;

/// The files that a pass reads, and the files whose places are asked for at once.
const FILES: usize = 20;
/// What a pass reads of plain files, but for a record that is longer. An archive is read whole, and counts after it.
const BYTES: u64 = 2 * 1024 * 1024;
/// What one import may hold.
const READINGS: usize = 10_000;

/// One pass over the rollouts. It is asked for the [`next_files`](Self::next_files), and told their places, until there are
/// none.
pub struct LimitsPass {
    limits: RolloutLimits,
    budget: Budget,
    files: std::vec::IntoIter<PathBuf>,
    files_left: usize,
    bytes_left: u64,
    found: FoundLimits,
}

/// What a pass found, to be stored all together.
#[derive(Debug, Default)]
pub struct FoundLimits {
    pub readings: Vec<LimitsReading>,
    /// How far each file was read, by its path.
    pub places: Vec<(String, Value)>,
    /// The histories that were left out, because there are too many files.
    pub unlisted: usize,
}

#[derive(Debug)]
pub struct LimitsReading {
    /// Where its line stands in the plain file. It is the same in the archive that Codex makes of that file.
    pub key: String,
    /// A [`QuotaObservation`](ai_usage_domain::quota::observation::QuotaObservation) as JSON.
    pub observation: ExactJson,
}

impl LimitsPass {
    /// Looks for the rollouts. None of them is read yet.
    pub fn begin(
        places: &CodexPlaces,
        budget: Budget,
        limits: RolloutLimits,
        cancellation: &CancellationToken,
    ) -> Result<Self, HistoryError> {
        let (files, unlisted) = list_active(&places.sessions, &budget, cancellation)?;
        Ok(Self {
            limits,
            budget,
            files: files.into_iter(),
            files_left: FILES,
            bytes_left: BYTES,
            found: FoundLimits {
                unlisted,
                ..FoundLimits::default()
            },
        })
    }

    /// The files whose places have to be known to go on. There are none once the pass has read enough.
    pub fn next_files(&self) -> Vec<String> {
        if self.is_full() {
            return Vec::new();
        }
        self.files
            .as_slice()
            .iter()
            .take(FILES)
            .map(|path| name_of(path))
            .collect()
    }

    /// Reads these files, each from its place on. A place that is none is the beginning.
    pub fn read(
        &mut self,
        places: &HashMap<String, Value>,
        cancellation: &CancellationToken,
    ) -> Result<(), HistoryError> {
        let files: Vec<PathBuf> = self.files.by_ref().take(FILES).collect();
        for path in files {
            if self.is_full() {
                break;
            }
            let name = name_of(&path);
            let place = places.get(&name).and_then(Place::of);
            if let Some(reached) = self.read_file(&path, place, cancellation)? {
                self.found.places.push((name, reached));
            }
        }
        Ok(())
    }

    pub fn finish(self) -> FoundLimits {
        self.found
    }

    fn is_full(&self) -> bool {
        self.files_left == 0 || self.bytes_left == 0 || self.found.readings.len() >= READINGS
    }

    /// The new place of the file. `None` when there is nothing in it that could be new.
    fn read_file(
        &mut self,
        path: &Path,
        place: Option<Place>,
        cancellation: &CancellationToken,
    ) -> Result<Option<Value>, HistoryError> {
        go_on(cancellation).map_err(|fault| fault.at(path))?;
        let metadata = regular(path).map_err(|fault| fault.at(path))?;
        let modified = modified_ms(&metadata);
        #[expect(clippy::cast_precision_loss, reason = "the date of a reading is far below 2^53")]
        let from = self.limits.from().as_millisecond() as f64;
        if modified > 0.0 && modified < from {
            return Ok(None);
        }
        let same = place.filter(|place| place.size == metadata.size() && place.modified == modified);
        if is_archive(path) {
            return self.read_archive(path, &metadata, same, cancellation);
        }
        if same.is_some_and(|place| place.offset >= place.size || place.is_waiting) {
            return Ok(None);
        }
        let offset = place
            .map(|place| place.offset)
            .filter(|offset| *offset <= metadata.size());
        self.read_plain(path, &metadata, offset.unwrap_or_default())
            .map(Some)
            .map_err(|fault| fault.at(path))
    }

    fn read_plain(&mut self, path: &Path, metadata: &Metadata, offset: u64) -> Result<Value, HistoryFault> {
        self.files_left -= 1;
        let rest = metadata.size() - offset;
        if rest == 0 {
            return Ok(place_at(metadata, [("offset", json!(offset))]));
        }
        let Piece { text, end, read } = self.next_lines(path, offset, rest)?;
        let (complete, begun) = text.split_at(end);
        let mut lines = Lines::new(&self.limits, &mut self.found.readings, name_of(path), offset);
        for line in complete.split_terminator('\n') {
            lines.take(line);
        }
        if let Some(offset) = lines.first_left_out {
            return Ok(place_at(metadata, [("offset", json!(offset))]));
        }
        let offset = lines.position;
        // Nothing follows until Codex goes on with the line that it has begun.
        let is_waiting = offset < metadata.size() && read >= rest && !begun.contains('\n');
        let waiting = is_waiting.then(|| ("awaitingAppend", json!(true)));
        Ok(place_at(
            metadata,
            [("offset", json!(offset))].into_iter().chain(waiting),
        ))
    }

    /// The whole lines that follow, as many as the pass has bytes left, and at least one when there is one.
    fn next_lines(&mut self, path: &Path, offset: u64, rest: u64) -> Result<Piece, HistoryFault> {
        let mut piece = self.next_bytes(path, offset, rest.min(self.bytes_left))?;
        piece.end = piece.text.rfind('\n').map_or(0, |at| at + 1);
        if piece.end > 0 || piece.read >= rest {
            return Ok(piece);
        }
        // It ends inside of a long line. Without the whole line the next pass would read its beginning again, for ever.
        let most_bytes = u64::try_from(self.budget.record_bytes).unwrap_or(u64::MAX);
        let mut piece = self.next_bytes(path, offset, rest.min(most_bytes.saturating_add(1)))?;
        piece.end = piece.text.find('\n').map_or(0, |at| at + 1);
        if piece.end == 0 && piece.read > most_bytes {
            return Err(HistoryFault::TooLarge(most_bytes));
        }
        Ok(piece)
    }

    fn next_bytes(&mut self, path: &Path, offset: u64, most_bytes: u64) -> Result<Piece, HistoryFault> {
        let opened = OpenFile::open(path, u64::MAX)?;
        let mut file = &opened.file;
        file.seek(SeekFrom::Start(offset))?;
        let mut bytes = Vec::new();
        file.take(most_bytes).read_to_end(&mut bytes)?;
        opened.is_still_at(path)?;
        let read = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
        self.bytes_left = self.bytes_left.saturating_sub(read);
        let text = match String::from_utf8(bytes) {
            Ok(text) => text,
            // The piece may end inside of a character, which the next one has whole.
            Err(error) if error.utf8_error().error_len().is_none() => {
                let whole = error.utf8_error().valid_up_to();
                let mut bytes = error.into_bytes();
                bytes.truncate(whole);
                String::from_utf8(bytes).map_err(|_| HistoryFault::NotUtf8)?
            }
            Err(_) => return Err(HistoryFault::NotUtf8),
        };
        Ok(Piece { text, end: 0, read })
    }

    /// Reads the whole archive again each time, for nobody can begin in the middle of one.
    fn read_archive(
        &mut self,
        path: &Path,
        metadata: &Metadata,
        same: Option<Place>,
        cancellation: &CancellationToken,
    ) -> Result<Option<Value>, HistoryError> {
        if same.is_some_and(|place| place.is_whole) {
            return Ok(None);
        }
        let plain = name_of(&path.with_file_name(format!("{}.jsonl", stem_of_path(path))));
        let mut lines = Lines::new(&self.limits, &mut self.found.readings, plain, 0);
        lines.from = same.map(|place| place.offset).unwrap_or_default();
        let whole = read_records(path, self.budget.limits(), cancellation, |line| lines.take(line))?;
        let (position, first_left_out) = (lines.position, lines.first_left_out);
        self.files_left -= 1;
        self.bytes_left = self.bytes_left.saturating_sub(whole.bytes);
        if whole.oversized > 0 {
            let most_bytes = u64::try_from(self.budget.record_bytes).unwrap_or(u64::MAX);
            return Err(HistoryFault::TooLarge(most_bytes).at(path));
        }
        // The last line need not end. Any other difference would give the readings names that the plain file did not give.
        if whole.carriage_returns > 0 || !(position == whole.bytes || position == whole.bytes + 1) {
            let why = "where its lines stood in the plain file is not known";
            return Err(HistoryFault::Archive(why.to_owned()).at(path));
        }
        Ok(Some(match first_left_out {
            Some(offset) => place_at(metadata, [("offset", json!(offset))]),
            None => {
                let end = json!(whole.bytes);
                place_at(metadata, [("decodedBytes", end.clone()), ("offset", end)])
            }
        }))
    }
}

/// A part of a plain file.
struct Piece {
    text: String,
    /// Where its last whole line ends, in the text.
    end: usize,
    /// The bytes that were read, some of which may be the start of a character and not in the text.
    read: u64,
}

/// Takes what the lines of one file say, until there are as many readings as one import may hold.
struct Lines<'a> {
    limits: &'a RolloutLimits,
    readings: &'a mut Vec<LimitsReading>,
    /// The path of the plain file.
    file: String,
    /// Where the next line begins in the plain file.
    position: u64,
    /// What stands before it was read by another pass.
    from: u64,
    /// Where the first line stands whose reading found no room.
    first_left_out: Option<u64>,
}

impl<'a> Lines<'a> {
    const fn new(limits: &'a RolloutLimits, readings: &'a mut Vec<LimitsReading>, file: String, position: u64) -> Self {
        Self {
            limits,
            readings,
            file,
            position,
            from: 0,
            first_left_out: None,
        }
    }

    /// The end of a line is one byte.
    fn take(&mut self, line: &str) {
        let position = self.position;
        self.position += u64::try_from(line.len()).unwrap_or(u64::MAX).saturating_add(1);
        if position < self.from || self.first_left_out.is_some() {
            return;
        }
        let Some(observation) = self.limits.read(line) else {
            return;
        };
        if self.readings.len() >= READINGS {
            self.first_left_out = Some(position);
            return;
        }
        let key = format!("{}:{position}", self.file);
        self.readings.push(LimitsReading { key, observation });
    }
}

/// How far a file was read, and what tells that it is still the same.
#[derive(Clone, Copy, Debug)]
struct Place {
    size: u64,
    modified: f64,
    offset: u64,
    /// The end of the file is the beginning of a line.
    is_waiting: bool,
    /// The file is an archive, and all of it was read.
    is_whole: bool,
}

impl Place {
    /// What the store holds may come from anybody. `None` for what is no place.
    fn of(value: &Value) -> Option<Self> {
        Some(Self {
            size: count(value.get("size"))?,
            modified: value.get("mtimeMs")?.as_f64()?,
            offset: count(value.get("offset"))?,
            is_waiting: match value.get("awaitingAppend") {
                None => false,
                Some(is_waiting) => is_waiting.as_bool()?,
            },
            is_whole: match value.get("decodedBytes") {
                None => false,
                bytes => count(bytes).map(|_| true)?,
            },
        })
    }
}

/// A place as both applications write it.
fn place_at<'a>(metadata: &Metadata, reached: impl IntoIterator<Item = (&'a str, Value)>) -> Value {
    let file = [
        ("dev", json!(metadata.dev())),
        ("ino", json!(metadata.ino())),
        ("mtimeMs", json!(modified_ms(metadata))),
        ("size", json!(metadata.size())),
    ];
    let members = file.into_iter().chain(reached);
    Value::Object(
        members
            .map(|(name, value)| (name.to_owned(), value))
            .collect::<Map<_, _>>(),
    )
}

fn name_of(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}
