//! What a line of a rollout says of the limits, and when. Nobody looks at what else it holds, so that may be nested as
//! deeply as it likes, where a [`Value`] has its limit.

use std::fmt;
use std::marker::PhantomData;

use serde::de::{Deserialize, Deserializer, Error, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::Value;

use crate::json_input;

#[derive(Debug, Default)]
pub(super) struct Line {
    pub(super) timestamp: Option<Value>,
    pub(super) payload: Payload,
}

#[derive(Debug, Default)]
pub(super) struct Payload {
    pub(super) limits: Option<Value>,
    pub(super) info: Info,
}

#[derive(Debug, Default)]
pub(super) struct Info {
    pub(super) limits: Option<Value>,
}

impl Line {
    /// `None` when it is no JSON.
    pub(super) fn read(text: &str) -> Option<Self> {
        let Members(line) = json_input::from_str(text).ok()?;
        Some(line)
    }
}

/// An object of which only some members are read.
trait Sparse: Default {
    fn read_member<'de, A: MapAccess<'de>>(&mut self, name: &str, members: &mut A) -> Result<(), A::Error>;
}

impl Sparse for Line {
    fn read_member<'de, A: MapAccess<'de>>(&mut self, name: &str, members: &mut A) -> Result<(), A::Error> {
        match name {
            "timestamp" => self.timestamp = members.next_value()?,
            "payload" => Members(self.payload) = members.next_value()?,
            _ => skip(members)?,
        }
        Ok(())
    }
}

impl Sparse for Payload {
    fn read_member<'de, A: MapAccess<'de>>(&mut self, name: &str, members: &mut A) -> Result<(), A::Error> {
        match name {
            "rate_limits" => self.limits = members.next_value()?,
            "info" => Members(self.info) = members.next_value()?,
            _ => skip(members)?,
        }
        Ok(())
    }
}

impl Sparse for Info {
    fn read_member<'de, A: MapAccess<'de>>(&mut self, name: &str, members: &mut A) -> Result<(), A::Error> {
        match name {
            "rate_limits" => self.limits = members.next_value()?,
            _ => skip(members)?,
        }
        Ok(())
    }
}

fn skip<'de, A: MapAccess<'de>>(members: &mut A) -> Result<(), A::Error> {
    members.next_value::<IgnoredAny>().map(drop)
}

/// The members of an object that are wanted. The last one of a name counts, as in JavaScript, and whatever is no object has
/// none.
struct Members<T>(T);

impl<'de, T: Sparse> Deserialize<'de> for Members<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(Wanted(PhantomData)).map(Self)
    }
}

struct Wanted<T>(PhantomData<T>);

impl<'de, T: Sparse> Visitor<'de> for Wanted<T> {
    type Value = T;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("any value")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut members: A) -> Result<T, A::Error> {
        let mut read = T::default();
        while let Some(name) = members.next_key::<String>()? {
            read.read_member(&name, &mut members)?;
        }
        Ok(read)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<T, A::Error> {
        while items.next_element::<IgnoredAny>()?.is_some() {}
        Ok(T::default())
    }

    fn visit_bool<E: Error>(self, _: bool) -> Result<T, E> {
        Ok(T::default())
    }

    fn visit_i64<E: Error>(self, _: i64) -> Result<T, E> {
        Ok(T::default())
    }

    fn visit_u64<E: Error>(self, _: u64) -> Result<T, E> {
        Ok(T::default())
    }

    fn visit_f64<E: Error>(self, _: f64) -> Result<T, E> {
        Ok(T::default())
    }

    fn visit_str<E: Error>(self, _: &str) -> Result<T, E> {
        Ok(T::default())
    }

    fn visit_unit<E: Error>(self) -> Result<T, E> {
        Ok(T::default())
    }
}
