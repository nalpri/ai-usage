//! What an engine writes to the log of events, and what becomes of an engine that cannot write it.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

#[path = "../../ai-usage-store-writer/tests/older_stores/mod.rs"]
mod older_stores;
mod story;
mod support;

use older_stores::OlderStores;
use support::{Machine, answering};

#[tokio::test]
async fn an_engine_tells_what_it_does() {
    let stores = OlderStores::load();
    let machine = Machine::new(&answering());
    stores.build(
        stores.released_ones().last().unwrap(),
        &machine.path("store/usage.sqlite"),
    );
    let engine = machine.serve().await;
    story::tell(&machine, engine).await;
    let events = story::events(&machine);
    let told: Vec<String> = events.iter().map(story::summary).collect();
    println!("{}", told.join("\n"));
}
