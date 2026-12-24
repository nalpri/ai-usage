//! Prints the OpenAPI description. `bun run generate:api` writes it to `packages/api-client/openapi.json`.

#[expect(clippy::print_stdout, reason = "this is what the program does")]
fn main() -> Result<(), serde_json::Error> {
    println!("{}", ai_usage_contract::openapi::document().to_pretty_json()?);
    Ok(())
}
