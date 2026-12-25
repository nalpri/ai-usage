//! The pages, which the server gives as files, over real HTTP.

use super::*;

const SHELL: (&str, Option<&str>) = ("shell.html plain", Some("script-src 'self'"));

#[tokio::test]
async fn pages_are_one_document_and_files_are_themselves() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    let immutable = Some("public,max-age=31536000,immutable");
    // What was asked, then the status, the content and the policy, and whether it may be kept.
    for (path, status, (content, policy), cache_control) in [
        ("/", 200, SHELL, Some("no-cache")),
        ("/quotas?provider=codex", 200, SHELL, Some("no-cache")),
        ("/sessions/a%2Fb", 200, SHELL, Some("no-cache")),
        ("/quotas/unknown", 404, SHELL, Some("no-cache")),
        ("/logo.png", 404, SHELL, Some("no-cache")),
        (
            "/_app/immutable/a.js",
            200,
            ("client/_app/immutable/a.js plain", None),
            immutable,
        ),
        // Its address may be written another way, and it is the same file.
        (
            "/%5Fapp/immutable/a.js",
            200,
            ("client/_app/immutable/a.js plain", None),
            immutable,
        ),
        (
            "/favicon.svg",
            200,
            ("client/favicon.svg plain", None),
            Some("no-cache"),
        ),
        (
            "/_app/data.txt",
            200,
            ("client/_app/data.txt plain", None),
            Some("no-cache"),
        ),
        ("/_app/immutable/gone.js", 404, ("", None), Some("no-store")),
        ("/_app/gone.js", 404, ("", None), Some("no-store")),
        ("/%5Fapp/immutable/gone.js", 404, ("", None), Some("no-store")),
        ("/_app%2Fgone.js", 404, ("", None), Some("no-store")),
        ("/_app/immutable", 404, ("", None), Some("no-store")),
        // What describes the pages is no file of theirs.
        ("/shell.json", 404, SHELL, Some("no-cache")),
    ] {
        for method in [Method::GET, Method::HEAD] {
            let (answered, headers, body) = answer_of(server.request(method.clone(), path)).await;
            assert_eq!(answered.as_u16(), status, "{method} {path}");
            let expected = if method == Method::HEAD { "" } else { content };
            assert_eq!(body, json!(expected), "{method} {path}");
            let header = |name: &str| headers.get(name).map(|value| value.to_str().unwrap());
            assert_eq!(header("content-security-policy"), policy, "{method} {path}");
            assert_eq!(header("cache-control"), cache_control, "{method} {path}");
            assert_eq!(header("referrer-policy"), Some("same-origin"), "{path}");
            assert_eq!(header("x-content-type-options"), Some("nosniff"), "{path}");
            for date in ["etag", "last-modified", "accept-ranges"] {
                assert_eq!(header(date), None, "{date} of {path}");
            }
        }
    }
}

#[tokio::test]
async fn an_address_that_cannot_be_decoded_is_a_bad_request() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    // By hand: a client that knows addresses would correct them.
    for path in ["/%", "/sessions/100%", "/sessions/%E0%A4%A", "/quotas/%ff", "/_app/%ff"] {
        let mut connection = TcpStream::connect(server.origin.trim_start_matches("http://"))
            .await
            .unwrap();
        let request = format!("GET {path} HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n");
        connection.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        connection.read_to_string(&mut answer).await.unwrap();
        assert!(answer.starts_with("HTTP/1.1 400 Bad Request\r\n"), "{path}: {answer}");
        assert!(answer.contains("cache-control: no-store\r\n"), "{path}: {answer}");
        assert!(
            answer.ends_with("\r\n\r\nThis address cannot be read.\n"),
            "{path}: {answer}"
        );
    }
}

#[tokio::test]
async fn the_shell_stays_the_one_of_its_policy() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    for name in ["shell.html", "shell.html.br", "shell.html.gz", "shell.json"] {
        std::fs::write(directory.path().join(name), "another build").unwrap();
    }
    for accepted in ["br", "gzip", "identity"] {
        let request = server
            .request(Method::GET, "/quotas")
            .header("accept-encoding", accepted);
        let content = request.send().await.unwrap().text().await.unwrap();
        assert!(content.starts_with("shell.html "), "{accepted}: {content}");
    }
}

#[tokio::test]
async fn pages_are_compressed_before_they_are_asked_for() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    for path in ["/quotas", "/_app/immutable/a.js"] {
        for (accepted, expected) in [
            ("gzip, deflate, br, zstd", Some("br")),
            ("gzip, deflate", Some("gzip")),
            ("br;q=0, gzip", Some("gzip")),
            ("identity", None),
        ] {
            let request = server.request(Method::GET, path).header("accept-encoding", accepted);
            let response = request.send().await.unwrap();
            let encoding = response.headers().get("content-encoding").cloned();
            assert_eq!(
                encoding.as_ref().map(|value| value.to_str().unwrap()),
                expected,
                "{path}: {accepted}"
            );
            assert_eq!(response.headers()["vary"], "accept-encoding");
            let content = response.text().await.unwrap();
            assert!(content.ends_with(expected.unwrap_or("plain")), "{path}: {content}");
        }
    }
}

#[tokio::test]
async fn a_browser_never_keeps_the_shell_of_another_build() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    // Two builds that a package gave one date, with shells of one size.
    let date = "Thu, 24 Dec 2037 00:00:00 GMT";
    for (name, value) in [
        ("if-modified-since", date),
        ("if-none-match", "*"),
        ("if-unmodified-since", "Thu, 01 Jan 1970 00:00:01 GMT"),
        ("range", "bytes=0-1"),
    ] {
        let (status, _, body) = answer_of(server.request(Method::GET, "/quotas").header(name, value)).await;
        assert_eq!((status.as_u16(), body), (200, json!("shell.html plain")), "{name}");
    }
}

#[tokio::test]
async fn pages_take_nothing_from_the_api_nor_from_its_guard() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    for (request, status, code) in [
        (server.request(Method::GET, "/api/nowhere"), 404, "NotFound"),
        (server.post("/rpc/quota/history", "{}"), 404, "NotFound"),
        (server.request(Method::GET, HISTORY), 405, "MethodNotAllowed"),
        (
            server
                .request(Method::GET, "/quotas")
                .header("sec-fetch-site", "cross-site"),
            403,
            "CrossOriginRequest",
        ),
        (
            server.request(Method::GET, "/quotas").header("host", "evil.example"),
            403,
            "UntrustedHost",
        ),
    ] {
        let (answered, headers, body) = answer_of(request).await;
        assert_eq!((answered.as_u16(), code_of(&body)), (status, code));
        assert_eq!(headers.get("content-security-policy"), None);
    }
    for path in ["/quotas", "/quotas/unknown", "/favicon.svg"] {
        let (status, headers, _) = answer_of(server.post(path, "{}")).await;
        assert_eq!(status.as_u16(), 405, "{path}");
        assert_eq!(headers["allow"], "GET,HEAD", "{path}");
    }
}

#[tokio::test]
async fn a_page_leaves_its_closing_slash() {
    let directory = directory_of_pages().unwrap();
    let mut server = Server::of_pages(&directory).await;
    server.client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    for (path, location) in [
        ("/quotas/", Some("/quotas")),
        ("/sessions/a/?tab=b&c=%2F", Some("/sessions/a?tab=b&c=%2F")),
        ("/unknown/", None),
        // A browser takes what begins with two slashes for another host.
        ("//quotas/", None),
        ("//evil.example/", None),
    ] {
        let (status, headers, _) = answer_of(server.request(Method::GET, path)).await;
        assert_eq!(status.as_u16(), if location.is_some() { 308 } else { 404 }, "{path}");
        let given = headers.get("location").map(|value| value.to_str().unwrap());
        assert_eq!(given, location, "{path}");
    }
}
