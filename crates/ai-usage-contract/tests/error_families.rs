//! Why each operation may refuse, for those who read no Rust: the pages show the words of an error that its operation
//! declares, and take any other for a failure of the server.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::collections::{BTreeMap, BTreeSet};

use ai_usage_contract::operation::Operation;

/// `packages/web-contract/src/rpc-error-families.test.ts` holds the list of the pages to the same file.
const WRITTEN: &str = include_str!("golden/error-families.json");

/// Two families can have the same word, for an answer that says more.
fn words_of<O: Operation>() -> (String, BTreeSet<String>) {
    let words = O::FAMILIES.iter().map(|(family, _)| family.as_str().to_owned());
    (O::ID.replace('.', "/"), words.collect())
}

#[test]
fn each_operation_declares_the_errors_that_the_pages_know_of_it() {
    let mut declared = BTreeMap::new();
    macro_rules! collect {
        ($($namespace:ident :: $operation:ident),+ $(,)?) => {
            $(declared.extend([words_of::<ai_usage_contract::$namespace::$operation>()]);)+
        };
    }
    ai_usage_contract::for_each_operation!(collect);
    let declared = format!("{}\n", serde_json::to_string_pretty(&declared).unwrap());
    assert!(
        declared == WRITTEN,
        "tests/golden/error-families.json is not what the operations declare:\n{declared}"
    );
}
