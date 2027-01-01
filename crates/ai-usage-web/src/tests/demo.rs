//! A demo. `tests/golden/demo.json` says what the one of the TypeScript application does; `tests/golden/demo.js` writes it.

use super::*;

fn golden() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/demo.json")).unwrap()
}

/// Each address gets there what it gets from the TypeScript server, whatever method asks for it.
#[tokio::test]
async fn a_demo_leads_from_each_address_where_the_other_one_does() {
    let pages = directory_of_demo_pages().unwrap();
    let server = Server::of_demo_pages(&pages).await;
    for route in golden()["routes"].as_array().unwrap() {
        let address = route["address"].as_str().unwrap();
        let decision = route["decision"].as_str().unwrap();
        let mut addresses = vec![address.to_owned()];
        if let Some(operation) = address.strip_prefix("/rpc") {
            addresses.push(format!("/api/v1{operation}"));
        }
        for (address, method) in addresses
            .iter()
            .flat_map(|address| [(address, Method::GET), (address, Method::POST)])
        {
            let (status, headers, body) = answer_of(server.request(method.clone(), address)).await;
            let location = headers.get("location").map(|location| location.to_str().unwrap());
            if decision == "redirect-report" {
                assert_eq!((status.as_u16(), location), (307, Some("/")), "{method} {address}");
            } else if decision == "not-found" || address.contains("/workThreads/") {
                assert_eq!((status.as_u16(), body), (404, json!("")), "{method} {address}");
                assert_eq!(headers["cache-control"], "no-store", "{method} {address}");
            } else if method == Method::GET {
                assert_eq!((location, body), (None, json!("shell.html plain")), "{address}");
            }
        }
    }
}
