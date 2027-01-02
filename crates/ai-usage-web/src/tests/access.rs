//! Which operations change something. A browser sends what a page of another site asks for, so each of them wants proof
//! that a page of this server asks.

use super::*;

/// Every operation that changes something, by its route. The list is written by hand: one that is missing in it, or that
/// became a question, is a decision.
const MUTATIONS: [&str; 19] = [
    "/api/v1/campaign/setLabelOverride",
    "/api/v1/delegation/cancel",
    "/api/v1/delegation/recordAcceptance",
    "/api/v1/delegation/saveSettings",
    "/api/v1/delegation/simulate",
    "/api/v1/projectGroup/save",
    "/api/v1/skills/createTargetDirectory",
    "/api/v1/skills/reconcileAll",
    "/api/v1/skills/reconcileOne",
    "/api/v1/skills/refreshSnapshot",
    "/api/v1/skills/saveConfig",
    "/api/v1/skills/saveManagedMarkdown",
    "/api/v1/skills/toggleProjection",
    "/api/v1/sync/setMachineLabel",
    "/api/v1/workAttempts/release",
    "/api/v1/workAttempts/start",
    "/api/v1/workAttempts/stop",
    "/api/v1/workRouting/qualify",
    "/api/v1/workThreads/command",
];

/// The route of each operation of the contract.
fn routes() -> Vec<String> {
    let mut routes = Vec::new();
    macro_rules! name_each {
        ($($namespace:ident :: $operation:ident),+ $(,)?) => {
            $(routes.push(ai_usage_contract::operation::path_of::<ai_usage_contract::$namespace::$operation>());)+
        };
    }
    ai_usage_contract::for_each_operation!(name_each);
    routes
}

/// The routes that refuse a request which does not say where it comes from, for that reason.
async fn routes_that_want_proof(server: &Server, routes: &[String]) -> Vec<String> {
    let mut wanting = Vec::new();
    for route in routes {
        let (status, _, answer) = answer_of(server.post(route, "{}")).await;
        if status == StatusCode::FORBIDDEN {
            assert_eq!(code_of(&answer), "CsrfRejected", "{route}");
            wanting.push(route.clone());
        }
    }
    wanting.sort();
    wanting
}

#[tokio::test]
async fn each_operation_that_changes_something_wants_proof_of_its_own_page_and_no_other_does() {
    let routes = routes();
    assert_eq!(routes.len(), 50);
    let server = Parts::default().serve().await;
    assert_eq!(routes_that_want_proof(&server, &routes).await, MUTATIONS);

    let signs: [(&str, &str); 3] = [
        ("origin", &server.origin),
        ("sec-fetch-site", "same-origin"),
        ("referer", &format!("{}/work", server.origin)),
    ];
    for route in MUTATIONS {
        for (name, value) in signs {
            // There is no home and no engine here, so nothing is done.
            let request = server.post(route, r#"{"nothing":"of this kind"}"#).header(name, value);
            let (status, _, answer) = answer_of(request).await;
            assert_ne!(status, StatusCode::FORBIDDEN, "{route} with {name}: {answer}");
        }
    }
}

#[tokio::test]
async fn a_demo_wants_the_same_proof_for_the_command_that_it_takes() {
    let server = Server::of_demo().await;
    assert_eq!(
        routes_that_want_proof(&server, &routes()).await,
        ["/api/v1/workThreads/command"]
    );
}
