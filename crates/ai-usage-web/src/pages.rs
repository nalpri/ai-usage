//! The pages of the application: files that `apps/web/static-app/shell-adapter.ts` writes, in `web` beside the directory
//! of the programs. Those of the demo are in `web-demo`. They are another build, and no server takes one for the other.
//!
//! Every page is one document, the shell, which asks the API for what it shows. The server tells documents from files: a
//! file that is not there is not found, and never the shell, which a script could not read.
//!
//! The shell, its policy and the list of pages are of one build, so they are read together when the server starts. Files
//! are read when they are asked for. A new build put in their place needs a new start of the server.

use std::io;
use std::path::{Path, PathBuf};
use std::{env, fs};

use axum::body::{Body, Bytes};
use axum::extract::Request;
use axum::http::header::{
    ACCEPT_ENCODING, ACCEPT_RANGES, ALLOW, CACHE_CONTROL, CONTENT_ENCODING, CONTENT_SECURITY_POLICY, CONTENT_TYPE,
    ETAG, LAST_MODIFIED, VARY,
};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse as _, Redirect, Response};
use serde::Deserialize;
use tower_http::services::ServeDir;

/// What the build names by its content, so that a name never stands for two files.
const IMMUTABLE: &str = "/_app/immutable/";
/// What only the build puts there.
const BUILT: &str = "/_app/";
/// Where the operations of the TypeScript server are, which a page of it that is still open asks for.
pub(crate) const ROOT_OF_BEFORE: &str = "/rpc";
/// Whose errors a program reads.
const APIS: [&str; 2] = ["/api", ROOT_OF_BEFORE];

/// `shell.json`, as the build writes it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ShellDescription {
    content_security_policy: String,
    /// Null for the pages of the application, which say so: a description that leaves it out is none.
    #[serde(deserialize_with = "Option::deserialize")]
    demo: Option<DemoDescription>,
    document_routes: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DemoDescription {
    management_paths: Vec<String>,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum PagesError {
    #[error("The pages cannot be read: {}: {error}", path.display())]
    Unreadable { path: PathBuf, error: io::Error },
    #[error("{} does not describe the pages: {error}", path.display())]
    Description { path: PathBuf, error: serde_json::Error },
    #[error("The content security policy in {} is no header.", path.display())]
    Policy { path: PathBuf },
    #[error("The pages in {} show made-up data, and only a demo may give them.", path.display())]
    OfDemo { path: PathBuf },
    #[error("The pages in {} are not those of the demo.", path.display())]
    NotOfDemo { path: PathBuf },
}

pub(crate) struct Pages {
    documents: Vec<DocumentRoute>,
    files: ServeDir,
    /// The pages that a demo leaves out, with everything below each. They lead back to the report.
    left_out: Vec<String>,
    shell: Shell,
}

/// The one document, in each form the build writes, with the policy that names its scripts.
struct Shell {
    brotli: Bytes,
    gzip: Bytes,
    plain: Bytes,
    policy: HeaderValue,
}

impl Pages {
    /// Where a candidate or an installation holds them: `<root>/web`, when this program is `<root>/bin/ai-usage-web`.
    pub(crate) fn directory(is_demo: bool) -> io::Result<PathBuf> {
        let program = env::current_exe()?;
        let root = program.parent().and_then(Path::parent).unwrap_or(Path::new("/"));
        Ok(root.join(if is_demo { "web-demo" } else { "web" }))
    }

    /// Nothing when there is no such directory: the server is then an API without pages.
    pub(crate) fn open(directory: &Path, is_demo: bool) -> Result<Option<Self>, PagesError> {
        match directory.try_exists() {
            Ok(true) => {}
            Ok(false) => return Ok(None),
            Err(error) => {
                return Err(PagesError::Unreadable {
                    path: directory.to_owned(),
                    error,
                });
            }
        }
        let read = |path: PathBuf| match fs::read(&path) {
            Ok(content) => Ok((path, Bytes::from(content))),
            Err(error) => Err(PagesError::Unreadable { path, error }),
        };
        let (_, plain) = read(directory.join("shell.html"))?;
        let (_, brotli) = read(directory.join("shell.html.br"))?;
        let (_, gzip) = read(directory.join("shell.html.gz"))?;
        let (path, description) = read(directory.join("shell.json"))?;
        let description: ShellDescription = match serde_json::from_slice(&description) {
            Ok(description) => description,
            Err(error) => return Err(PagesError::Description { path, error }),
        };
        let left_out = match description.demo {
            Some(demo) if is_demo => demo.management_paths,
            None if !is_demo => Vec::new(),
            Some(_) => {
                let path = directory.to_owned();
                return Err(PagesError::OfDemo { path });
            }
            None => {
                let path = directory.to_owned();
                return Err(PagesError::NotOfDemo { path });
            }
        };
        let policy =
            HeaderValue::try_from(description.content_security_policy).map_err(|_| PagesError::Policy { path })?;
        Ok(Some(Self {
            documents: description
                .document_routes
                .iter()
                .map(|route| DocumentRoute::of(route))
                .collect(),
            files: ServeDir::new(directory.join("client"))
                .append_index_html_on_directories(false)
                .precompressed_br()
                .precompressed_gzip(),
            left_out,
            shell: Shell {
                brotli,
                gzip,
                plain,
                policy,
            },
        }))
    }

    /// Whatever is asked for outside the API.
    pub(crate) async fn answer(&self, request: Request) -> Response {
        // Nothing of the pages reads a body.
        let (request, _) = request.into_parts();
        // As the address is written, and whatever is asked of it.
        if self.left_out.iter().any(|root| is_within(request.uri.path(), root)) {
            return Redirect::temporary("/").into_response();
        }
        if request.method != Method::GET && request.method != Method::HEAD {
            return (StatusCode::METHOD_NOT_ALLOWED, [(ALLOW, "GET,HEAD")]).into_response();
        }
        let path = request.uri.path();
        let Some(segments) = segments_of(path) else {
            // The application cannot read its own address then, so the shell would stay blank.
            let headers = [(CACHE_CONTROL, "no-store"), (CONTENT_TYPE, "text/plain; charset=utf-8")];
            return (StatusCode::BAD_REQUEST, headers, "This address cannot be read.\n").into_response();
        };
        if self.is_document(&segments) {
            return self.shell.answer(&request.headers, StatusCode::OK);
        }
        let is_page_with_slash = segments
            .split_last()
            .is_some_and(|(last, page)| last.is_empty() && self.is_document(page));
        if let Some(canonical) = path.strip_suffix('/').filter(|_| is_page_with_slash) {
            let query = request.uri.query().map(|query| format!("?{query}")).unwrap_or_default();
            return Redirect::permanent(&format!("{canonical}{query}")).into_response();
        }

        // The files are looked up by the decoded path too.
        let decoded = segments.join("/");
        let mut file = self.files.clone();
        let mut response = without_dates(file.try_call(plain(&request)).await);
        if response.status() == StatusCode::NOT_FOUND && !decoded.starts_with(BUILT) {
            // The application says itself, in its own words, that there is no such page.
            return self.shell.answer(&request.headers, StatusCode::NOT_FOUND);
        }
        let cached = match response.status() {
            StatusCode::OK if decoded.starts_with(IMMUTABLE) => "public,max-age=31536000,immutable",
            StatusCode::OK => "no-cache",
            _ => "no-store",
        };
        response
            .headers_mut()
            .insert(CACHE_CONTROL, HeaderValue::from_static(cached));
        response
    }

    fn is_document(&self, segments: &[String]) -> bool {
        self.documents.iter().any(|route| route.holds(segments))
    }
}

impl Shell {
    /// Never kept without asking: it names the files of one build, which leave with it.
    fn answer(&self, request: &HeaderMap, status: StatusCode) -> Response {
        let (content, encoding) = match encoding_of(request) {
            Some(Encoding::Brotli) => (&self.brotli, Some("br")),
            Some(Encoding::Gzip) => (&self.gzip, Some("gzip")),
            None => (&self.plain, None),
        };
        let mut response = (status, content.clone()).into_response();
        let headers = response.headers_mut();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("text/html"));
        headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        headers.insert(VARY, HeaderValue::from_static("accept-encoding"));
        headers.insert(CONTENT_SECURITY_POLICY, self.policy.clone());
        if let Some(encoding) = encoding {
            headers.insert(CONTENT_ENCODING, HeaderValue::from_static(encoding));
        }
        response
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Encoding {
    Brotli,
    Gzip,
}

/// What the client likes best of the forms there are, and the smaller one when it does not say. Nothing is as it is.
fn encoding_of(request: &HeaderMap) -> Option<Encoding> {
    let accepted: Vec<(String, f32)> = request
        .get_all(ACCEPT_ENCODING)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(|accepted| {
            let mut parts = accepted.split(';').map(str::trim);
            let name = parts.next().unwrap_or_default().to_ascii_lowercase();
            let weight = parts.find_map(|part| part.strip_prefix("q=").or_else(|| part.strip_prefix("Q=")));
            // A weight that is no number is of no client that is known.
            (name, weight.map_or(1.0, |weight| weight.parse().unwrap_or(0.0)))
        })
        .collect();
    let weight = |name: &str| {
        accepted
            .iter()
            .find(|(known, _)| known == name)
            .map(|(_, weight)| *weight)
    };
    let compressed = |name: &str| weight(name).or_else(|| weight("*")).unwrap_or(0.0);
    let (brotli, gzip) = (compressed("br"), compressed("gzip"));
    let best = brotli.max(gzip);
    if best <= 0.0 || weight("identity").is_some_and(|identity| identity > best) {
        return None;
    }
    Some(if brotli >= gzip {
        Encoding::Brotli
    } else {
        Encoding::Gzip
    })
}

/// Whether the API answers there, whatever it knows of the path.
pub(crate) fn is_of_api(path: &str) -> bool {
    APIS.iter().any(|root| is_within(path, root))
}

/// Whether a path is this one, or one below it.
pub(crate) fn is_within(path: &str, root: &str) -> bool {
    path.strip_prefix(root)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// The method, the path and the encodings. A file is given whole or not at all, whatever a browser holds of it already.
fn plain(request: &Parts) -> Request {
    let mut plain = Request::new(Body::empty());
    request.method.clone_into(plain.method_mut());
    request.uri.clone_into(plain.uri_mut());
    for encodings in request.headers.get_all(ACCEPT_ENCODING) {
        plain.headers_mut().append(ACCEPT_ENCODING, encodings.clone());
    }
    plain
}

/// A date and a size say nothing of a content: packages give every file one date, and two builds make a shell of one size.
/// A browser that asked with them would keep the shell of the build before, whose files are gone.
fn without_dates<B>(answered: io::Result<Response<B>>) -> Response
where
    B: axum::body::HttpBody<Data = axum::body::Bytes> + Send + 'static,
    B::Error: Into<axum::BoxError>,
{
    match answered {
        Ok(response) => {
            let mut response = response.map(Body::new);
            for name in [ACCEPT_RANGES, ETAG, LAST_MODIFIED] {
                response.headers_mut().remove(name);
            }
            response
        }
        Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => {
            StatusCode::NOT_FOUND.into_response()
        }
        Err(error) => {
            crate::output::tell_failure("pages", &error.to_string());
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

/// A path of the application, `/sessions/{rowId}` for instance.
#[derive(Clone)]
struct DocumentRoute(Vec<Segment>);

#[derive(Clone)]
enum Segment {
    Literal(String),
    Parameter,
}

impl DocumentRoute {
    fn of(route: &str) -> Self {
        let segments = route.split('/').map(|segment| {
            if segment.starts_with('{') && segment.ends_with('}') {
                Segment::Parameter
            } else {
                Segment::Literal(segment.to_owned())
            }
        });
        Self(segments.collect())
    }

    fn holds(&self, segments: &[String]) -> bool {
        segments.len() == self.0.len()
            && self.0.iter().zip(segments).all(|(known, segment)| match known {
                Segment::Literal(literal) => literal == segment,
                Segment::Parameter => !segment.is_empty(),
            })
    }
}

/// The path as the application reads it, which matches its pages after it has decoded the address. Nothing when it cannot
/// be decoded: an escape that is not finished, or bytes that are no text.
fn segments_of(path: &str) -> Option<Vec<String>> {
    path.split('/').map(decoded).collect()
}

fn decoded(segment: &str) -> Option<String> {
    let mut bytes = segment.bytes();
    let mut content = Vec::with_capacity(segment.len());
    while let Some(byte) = bytes.next() {
        content.push(match byte {
            b'%' => hexadecimal(bytes.next()?)? << 4 | hexadecimal(bytes.next()?)?,
            _ => byte,
        });
    }
    String::from_utf8(content).ok()
}

fn hexadecimal(digit: u8) -> Option<u8> {
    char::from(digit)
        .to_digit(16)
        .and_then(|digit| u8::try_from(digit).ok())
}

#[cfg(test)]
pub(crate) mod tests {
    use std::error::Error;

    use tempfile::TempDir;

    use super::*;

    /// As the build writes them, with contents that name their encoding.
    pub(crate) fn directory_of_pages() -> io::Result<TempDir> {
        let directory = TempDir::new()?;
        let write = |path: &str, content: &str| {
            let path = directory.path().join(path);
            fs::create_dir_all(path.parent().unwrap_or(directory.path()))?;
            fs::write(path, content)
        };
        for file in [
            "shell.html",
            "client/_app/immutable/a.js",
            "client/_app/data.txt",
            "client/favicon.svg",
        ] {
            write(file, &format!("{file} plain"))?;
            write(&format!("{file}.br"), &format!("{file} br"))?;
            write(&format!("{file}.gz"), &format!("{file} gzip"))?;
        }
        write(
            "shell.json",
            r#"{"contentSecurityPolicy":"script-src 'self'","demo":null,"documentRoutes":["/","/quotas","/sessions/{rowId}"]}"#,
        )?;
        Ok(directory)
    }

    /// The same, as the build of the demo writes them.
    pub(crate) fn directory_of_demo_pages() -> io::Result<TempDir> {
        let directory = directory_of_pages()?;
        let description = directory.path().join("shell.json");
        let of_demo = r#""demo":{"managementPaths":["/skills","/sync","/sources","/delegation","/quotas"]}"#;
        fs::write(
            &description,
            fs::read_to_string(&description)?.replace(r#""demo":null"#, of_demo),
        )?;
        Ok(directory)
    }

    #[test]
    fn a_page_is_told_from_everything_else() -> Result<(), Box<dyn Error>> {
        let directory = directory_of_pages()?;
        let pages = Pages::open(directory.path(), false)?.ok_or("no pages")?;
        let is_document = |path: &str| segments_of(path).is_some_and(|segments| pages.is_document(&segments));
        for path in [
            "/",
            "/quotas",
            "/%71uotas",
            "/%73essions/a",
            "/sessions/a",
            "/sessions/a%2Fb",
            "/sessions/100%25",
            "/sessions/%C3%A9",
        ] {
            assert!(is_document(path), "{path}");
        }
        for path in [
            "",
            "//",
            "/quotas/",
            "/Quotas",
            "/quotas/a",
            "/sessions",
            "/sessions/",
            "/sessions/a/b",
            "//quotas",
            "/shell.html",
            "/sessions%2Fa",
            "/%2571uotas",
        ] {
            assert!(!is_document(path), "{path}");
        }
        Ok(())
    }

    #[test]
    fn an_address_that_cannot_be_decoded_is_none() {
        for path in [
            "/%",
            "/sessions/100%",
            "/sessions/%E0%A4%A",
            "/%ff",
            "/%zz",
            "/%+1",
            "/%C3/%A9",
            "/%ED%A0%80",
        ] {
            assert_eq!(segments_of(path), None, "{path}");
        }
        assert_eq!(
            segments_of("/a%2Fb/%25"),
            Some(["", "a/b", "%"].map(str::to_owned).to_vec())
        );
    }

    #[test]
    fn the_shell_has_the_encoding_the_client_likes_best() -> Result<(), Box<dyn Error>> {
        use Encoding::{Brotli, Gzip};
        for (accepted, expected) in [
            (None, None),
            (Some(""), None),
            (Some("identity"), None),
            (Some("deflate, zstd"), None),
            (Some("gzip, deflate, br, zstd"), Some(Brotli)),
            (Some("GZIP"), Some(Gzip)),
            (Some("br;q=0.5, gzip;q=0.8"), Some(Gzip)),
            (Some("br; q=0, gzip"), Some(Gzip)),
            (Some("br;q=0, gzip;q=0"), None),
            (Some("*"), Some(Brotli)),
            (Some("br;q=0, *"), Some(Gzip)),
            (Some("*;q=1, identity;q=0"), Some(Brotli)),
            (Some("identity, gzip;q=0.5"), None),
        ] {
            let mut headers = HeaderMap::new();
            if let Some(accepted) = accepted {
                headers.insert(ACCEPT_ENCODING, HeaderValue::from_str(accepted)?);
            }
            assert_eq!(encoding_of(&headers), expected, "{accepted:?}");
        }
        Ok(())
    }

    /// As a browser never writes them.
    #[tokio::test]
    async fn no_path_leads_out_of_the_files() -> Result<(), Box<dyn Error>> {
        let directory = directory_of_pages()?;
        let pages = Pages::open(directory.path(), false)?.ok_or("no pages")?;
        for path in [
            "/_app/../../shell.json",
            "/_app/%2e%2e/%2e%2e/shell.json",
            "/_app/..%2f..%2fshell.json",
            "/_app/%2Fetc/passwd",
            "/_app/%00",
        ] {
            let mut request = Request::new(Body::empty());
            *request.uri_mut() = path.parse()?;
            assert_eq!(pages.answer(request).await.status(), StatusCode::NOT_FOUND, "{path}");
        }
        Ok(())
    }

    #[test]
    fn only_the_paths_of_programs_are_of_the_api() {
        for path in ["/api", "/api/", "/api/v1/quota/history", "/rpc/quota/history"] {
            assert!(is_of_api(path), "{path}");
        }
        for path in ["/", "/apis", "/rpc-notes", "/quotas/api"] {
            assert!(!is_of_api(path), "{path}");
        }
    }

    #[test]
    fn pages_are_whole_or_the_server_does_not_start() -> Result<(), Box<dyn Error>> {
        let directory = directory_of_pages()?;
        let nowhere = directory.path().join("nowhere");
        assert!(Pages::open(&nowhere, false)?.is_none());

        let description = directory.path().join("shell.json");
        for (content, expected) in [
            ("{", "does not describe the pages"),
            (
                r#"{"demo":null,"documentRoutes":[]}"#,
                "missing field `contentSecurityPolicy`",
            ),
            // Of a demo or not: the pages say it themselves.
            (
                r#"{"contentSecurityPolicy":"a","documentRoutes":[]}"#,
                "missing field `demo`",
            ),
            (
                r#"{"contentSecurityPolicy":"a\nb","demo":null,"documentRoutes":[]}"#,
                "is no header",
            ),
        ] {
            fs::write(&description, content)?;
            let error = Pages::open(directory.path(), false)
                .err()
                .ok_or("it opened")?
                .to_string();
            assert!(error.contains(expected), "{error}");
        }
        fs::remove_file(&description)?;
        let error = Pages::open(directory.path(), false)
            .err()
            .ok_or("it opened")?
            .to_string();
        assert!(error.starts_with("The pages cannot be read: "), "{error}");
        Ok(())
    }

    #[test]
    fn the_pages_of_a_demo_and_those_of_the_application_are_never_taken_for_each_other() -> Result<(), Box<dyn Error>> {
        let (live, demo) = (directory_of_pages()?, directory_of_demo_pages()?);
        assert!(Pages::open(live.path(), false)?.is_some());
        assert!(Pages::open(demo.path(), true)?.is_some());
        for (directory, is_demo, expected) in [
            (&demo, false, "show made-up data, and only a demo may give them."),
            (&live, true, "are not those of the demo."),
        ] {
            let error = Pages::open(directory.path(), is_demo).err().ok_or("it opened")?;
            assert!(error.to_string().ends_with(expected), "{error}");
        }
        Ok(())
    }
}
