//! The arguments of a call against the definition of its tool.
//!
//! The definitions hold JSON Schema as Effect writes it, and the TypeScript server checks a call with Effect. Everything
//! that is wrong is told in its words and its order: first the names that the tool does not know, then its own members.

use std::ops::RangeInclusive;

use ai_usage_domain::json_input::{in_order, infinity_of, is_out_of_range};
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::text::is_longer;
use serde_json::{Map, Value};

use crate::message::{is_integer, object};

/// So many items of lists and members of objects, at any depth.
const MOST_ELEMENTS: usize = 64;
/// In UTF-16 units. A longer name of the client is cut before it is told.
const LONGEST_UNKNOWN_NAME: usize = 64;

/// The patterns of the definitions. No library of regular expressions is here for three of them.
const PATTERNS: [Pattern; 3] = [
    Pattern {
        text: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
        shortest: 0,
        matches: is_uuid,
    },
    Pattern {
        text: "^[A-Za-z0-9._/@{}^~+-]{1,256}$",
        shortest: 1,
        matches: |text| is_made_of(text, "._/@{}^~+-", 1..=256),
    },
    Pattern {
        text: "^[A-Za-z0-9._:-]{8,128}$",
        shortest: 8,
        matches: |text| is_made_of(text, "._:-", 8..=128),
    },
];

struct Pattern {
    text: &'static str,
    /// The least UTF-16 units that Effect asks for beside the pattern. JSON Schema counts characters instead, so what a
    /// definition says is the half of it.
    shortest: usize,
    matches: fn(&str) -> bool,
}

/// Why the arguments are refused, if they are.
pub(crate) fn refusal(tool: &str, schema: &Value, arguments: &Value) -> Option<String> {
    if elements(arguments) > MOST_ELEMENTS {
        return Some(format!(
            "Invalid arguments for tool {tool}: arguments contain more than the maximum of {MOST_ELEMENTS} elements"
        ));
    }
    let mut issues = Vec::new();
    check(schema, arguments, "", &mut issues);
    (!issues.is_empty()).then(|| {
        format!(
            "Input validation error: Invalid arguments for tool {tool}: {}",
            issues.join(", ")
        )
    })
}

fn elements(value: &Value) -> usize {
    match value {
        Value::Array(items) => items.len() + items.iter().map(elements).sum::<usize>(),
        Value::Object(members) if !is_out_of_range(value) => {
            members.len() + members.values().map(elements).sum::<usize>()
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) | Value::Object(_) => 0,
    }
}

fn check(schema: &Value, value: &Value, path: &str, issues: &mut Vec<String>) {
    let mut refuse = |message: &str| issues.push(format!("{path}: {message}"));
    if let Some(words) = schema["enum"].as_array() {
        if !words.iter().any(|word| is_same(word, value)) {
            let words: Vec<String> = words.iter().map(stringify).collect();
            refuse(&format!("Expected {}", words.join(" | ")));
        }
        return;
    }
    if let Some(options) = schema["anyOf"].as_array() {
        // Every option of a definition is an object with one kind of its own.
        let kind_of = |option: &Value| option["properties"]["kind"]["enum"][0].clone();
        if let Some(option) = options.iter().find(|option| kind_of(option) == value["kind"]) {
            return check(option, value, path, issues);
        }
        let kinds: Vec<String> = options
            .iter()
            .map(|option| format!("{{ readonly \"kind\": {}, ... }}", kind_of(option)))
            .collect();
        return refuse(&format!("Expected {}", kinds.join(" | ")));
    }
    match schema["type"].as_str() {
        Some("object") => match object(value) {
            Some(members) => check_members(schema, members, path, issues),
            None => refuse("Expected object"),
        },
        Some("array") => match value.as_array() {
            Some(items) => check_items(schema, items, path, issues),
            None => refuse("Expected array"),
        },
        Some("string") => match value.as_str() {
            Some(text) => check_text(schema, text, refuse),
            None => refuse("Expected string"),
        },
        Some("boolean") => {
            if !value.is_boolean() {
                refuse("Expected boolean");
            }
        }
        Some(kind @ ("integer" | "number")) => {
            let infinity = infinity_of(value);
            let Some(number) = infinity.or_else(|| value.as_f64()) else {
                return refuse("Expected number");
            };
            if kind == "integer" && !is_integer(number) {
                refuse("Expected an integer");
            } else if kind == "number" && infinity.is_some() {
                refuse("Expected a finite number");
            }
            let (minimum, maximum) = (&schema["minimum"], &schema["maximum"]);
            if minimum.as_f64().is_some_and(|minimum| number < minimum)
                || maximum.as_f64().is_some_and(|maximum| number > maximum)
            {
                refuse(&format!("Expected a value between {minimum} and {maximum}"));
            }
        }
        // A definition that says something else has to be learnt here first.
        _ => refuse("Expected another definition"),
    }
}

fn is_same(word: &Value, value: &Value) -> bool {
    // `1.0` is 1 in JavaScript.
    word == value || word.as_f64().is_some_and(|number| value.as_f64() == Some(number))
}

fn check_members(schema: &Value, members: &Map<String, Value>, path: &str, issues: &mut Vec<String>) {
    let below = |name: &str| {
        if path.is_empty() {
            name.to_owned()
        } else {
            format!("{path}.{name}")
        }
    };
    let known = object(&schema["properties"]);
    if schema["additionalProperties"] == false {
        for (name, _) in in_order(members) {
            let is_known = known.is_some_and(|known| known.contains_key(name));
            // Effect does not see this one.
            if !is_known && name != "__proto__" {
                issues.push(format!("{}: Expected no excess property", below(&shown(name))));
            }
        }
    }
    let required = |name: &str| {
        let required = schema["required"].as_array();
        required.is_some_and(|required| required.iter().any(|required| required == name))
    };
    for (name, schema) in known.into_iter().flatten() {
        match members.get(name) {
            Some(value) => check(schema, value, &below(name), issues),
            None if required(name) => issues.push(format!("{}: Missing key", below(name))),
            None => {}
        }
    }
}

fn check_items(schema: &Value, items: &[Value], path: &str, issues: &mut Vec<String>) {
    let earlier = issues.len();
    for (index, item) in items.iter().enumerate() {
        check(&schema["items"], item, &format!("{path}.{index}"), issues);
    }
    if issues.len() > earlier {
        return;
    }
    if let Some(fewest) = length(&schema["minItems"])
        && items.len() < fewest
    {
        issues.push(format!("{path}: Expected a value with a length of at least {fewest}"));
    }
    if let Some(most) = length(&schema["maxItems"])
        && items.len() > most
    {
        issues.push(format!("{path}: Expected a value with a length of at most {most}"));
    }
}

fn check_text(schema: &Value, text: &str, mut refuse: impl FnMut(&str)) {
    let pattern = schema["pattern"].as_str();
    let known = PATTERNS.iter().find(|known| Some(known.text) == pattern);
    let shortest = known.map_or_else(|| length(&schema["minLength"]).unwrap_or(0), |known| known.shortest);
    if shortest > 0 && !is_longer(text, shortest - 1) {
        refuse(&format!("Expected a value with a length of at least {shortest}"));
    }
    if let Some(longest) = length(&schema["maxLength"])
        && is_longer(text, longest)
    {
        refuse(&format!("Expected a value with a length of at most {longest}"));
    }
    // Nothing matches a pattern that is not known here.
    if let Some(pattern) = pattern
        && !known.is_some_and(|known| (known.matches)(text))
    {
        refuse(&format!("Expected a string matching the RegExp {pattern}"));
    }
}

fn length(bound: &Value) -> Option<usize> {
    bound.as_u64().and_then(|bound| usize::try_from(bound).ok())
}

/// A name that the client made up, without the half of a character that a cut would leave.
fn shown(name: &str) -> String {
    if !is_longer(name, LONGEST_UNKNOWN_NAME) {
        return name.to_owned();
    }
    let mut units = 0;
    let mut start: String = name
        .chars()
        .take_while(|character| {
            units += character.len_utf16();
            units <= LONGEST_UNKNOWN_NAME
        })
        .collect();
    start.push('…');
    start
}

fn is_uuid(text: &str) -> bool {
    let is_digits = |part: &str| part.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    text.split('-').map(str::len).eq([8, 4, 4, 4, 12]) && text.split('-').all(is_digits)
}

fn is_made_of(text: &str, marks: &str, lengths: RangeInclusive<usize>) -> bool {
    lengths.contains(&text.len())
        && text
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || marks.contains(character))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A keyword or a pattern that nobody checks here would let through what the TypeScript server refuses.
    #[test]
    fn everything_that_the_definitions_say_is_checked() {
        fn look_at(schema: &Value) {
            for (keyword, said) in schema.as_object().unwrap() {
                match keyword.as_str() {
                    "additionalProperties" => assert_eq!(said, false),
                    "anyOf" => said.as_array().unwrap().iter().for_each(look_at),
                    "items" => look_at(said),
                    "properties" => said.as_object().unwrap().values().for_each(look_at),
                    "pattern" => assert!(PATTERNS.iter().any(|known| said == known.text), "{said}"),
                    "type" => assert!(
                        ["array", "boolean", "integer", "number", "object", "string"]
                            .iter()
                            .any(|known| said == known)
                    ),
                    "enum" | "maxItems" | "maxLength" | "maximum" | "minItems" | "minLength" | "minimum"
                    | "required" => {}
                    // What reads the member knows it as well.
                    "default" => {}
                    // The one object that is open says so here.
                    "allOf" => assert_eq!(said.to_string(), r#"[{"type":"object","additionalProperties":{}}]"#),
                    _ => panic!("{keyword} is not checked"),
                }
            }
        }
        for (_, definition) in crate::tools::definitions().unwrap() {
            look_at(&definition["inputSchema"]);
        }
    }
}
