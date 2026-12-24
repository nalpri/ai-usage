//! The pages of the application: files that `apps/web/static-app/shell-adapter.ts` writes, in `web` beside the directory
//! of the programs.
//!
//! Every page is one document, the shell, which asks the API for what it shows. The server tells documents from files: a
//! file that is not there is not found, and never the shell, which a script could not read.

use std::io;
use std::path::{Path, PathBuf};
use std::{env, fs};

use axum::body::Body;
use axum::extract::Request;
use axum::http::header::{ACCEPT_ENCODING, ACCEPT_RANGES, CACHE_CONTROL, CONTENT_SECURITY_POLICY, ETAG, LAST_MODIFIED};
use axum::http::request::Parts;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse as _, Redirect, Response};
use serde::Deserialize;
use tower_http::services::{ServeDir, ServeFile};

/// What the build names by its content, so that a name never stands for two files.
const IMMUTABLE: &str = "/_app/immutable/";
/// What only the build puts there.
const BUILT: &str = "/_app/";
/// Whose errors a program reads. The second one is of the TypeScript server, for a page of it that is still open.
const APIS: [&str; 2] = ["/api", "/rpc"];

/// `shell.json`, as the build writes it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ShellDescription {
    content_security_policy: String,
    document_routes: Vec<String>,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum PagesError {
    #[error("The pages cannot be read: {}: {error}", path.display())]
    Unreadable { path: PathBuf, error: io::Error },
    #[error("{} does not describe the pages: {error}", path.display())]
    Description { path: PathBuf, error: serde_json::Error },
    #[error("The content security policy in {} is no header.", path.display())]
    Policy { path: PathBuf },
}

#[derive(Clone)]
pub(crate) struct Pages {
    documents: Vec<DocumentRoute>,
    files: ServeDir,
    policy: HeaderValue,
    shell: ServeFile,
}

impl Pages {
    /// Where a candidate or an installation holds them: `<root>/web`, when this program is `<root>/bin/ai-usage-web`.
    pub(crate) fn directory() -> io::Result<PathBuf> {
        let program = env::current_exe()?;
        let root = program.parent().and_then(Path::parent).unwrap_or(Path::new("/"));
        Ok(root.join("web"))
    }

    /// Nothing when there is no such directory: the server is then an API without pages.
    pub(crate) fn open(directory: &Path) -> Result<Option<Self>, PagesError> {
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
            Ok(content) => Ok((path, content)),
            Err(error) => Err(PagesError::Unreadable { path, error }),
        };
        let (shell, _) = read(directory.join("shell.html"))?;
        let (path, description) = read(directory.join("shell.json"))?;
        let description: ShellDescription = match serde_json::from_slice(&description) {
            Ok(description) => description,
            Err(error) => return Err(PagesError::Description { path, error }),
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
            policy,
            shell: ServeFile::new(shell).precompressed_br().precompressed_gzip(),
        }))
    }

    /// Whatever is asked for outside the API.
    pub(crate) async fn answer(&self, request: Request) -> Response {
        // Nothing of the pages reads a body.
        let (request, _) = request.into_parts();
        let path = request.uri.path();
        if self.is_document(path) {
            return self.shell(&request, StatusCode::OK).await;
        }
        if let Some(canonical) = path.strip_suffix('/').filter(|path| self.is_document(path)) {
            let query = request.uri.query().map(|query| format!("?{query}")).unwrap_or_default();
            return Redirect::permanent(&format!("{canonical}{query}")).into_response();
        }

        let is_immutable = path.starts_with(IMMUTABLE);
        let mut file = self.files.clone();
        let mut response = without_dates(file.try_call(plain(&request)).await);
        if response.status() == StatusCode::NOT_FOUND && !path.starts_with(BUILT) {
            // The application says itself, in its own words, that there is no such page.
            return self.shell(&request, StatusCode::NOT_FOUND).await;
        }
        let cached = match response.status() {
            StatusCode::OK if is_immutable => "public,max-age=31536000,immutable",
            StatusCode::OK => "no-cache",
            _ => "no-store",
        };
        response
            .headers_mut()
            .insert(CACHE_CONTROL, HeaderValue::from_static(cached));
        response
    }

    /// Never kept without asking: it names the files of one build, which leave with it.
    async fn shell(&self, request: &Parts, status: StatusCode) -> Response {
        let mut shell = self.shell.clone();
        let mut response = without_dates(shell.try_call(plain(request)).await);
        if response.status() == StatusCode::OK {
            *response.status_mut() = status;
        }
        let headers = response.headers_mut();
        headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        headers.insert(CONTENT_SECURITY_POLICY, self.policy.clone());
        response
    }

    fn is_document(&self, path: &str) -> bool {
        self.documents.iter().any(|route| route.holds(path))
    }
}

/// Whether the API answers there, whatever it knows of the path.
pub(crate) fn is_of_api(path: &str) -> bool {
    APIS.iter().any(|root| {
        path.strip_prefix(root)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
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

    fn holds(&self, path: &str) -> bool {
        let segments: Vec<&str> = path.split('/').collect();
        segments.len() == self.0.len()
            && self.0.iter().zip(segments).all(|(known, segment)| match known {
                Segment::Literal(literal) => literal == segment,
                Segment::Parameter => !segment.is_empty(),
            })
    }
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
            r#"{"contentSecurityPolicy":"script-src 'self'","documentRoutes":["/","/quotas","/sessions/{rowId}"]}"#,
        )?;
        Ok(directory)
    }

    #[test]
    fn a_page_is_told_from_everything_else() -> Result<(), Box<dyn Error>> {
        let directory = directory_of_pages()?;
        let pages = Pages::open(directory.path())?.ok_or("no pages")?;
        for path in ["/", "/quotas", "/sessions/a", "/sessions/a%2Fb"] {
            assert!(pages.is_document(path), "{path}");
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
        ] {
            assert!(!pages.is_document(path), "{path}");
        }
        Ok(())
    }

    /// As a browser never writes them.
    #[tokio::test]
    async fn no_path_leads_out_of_the_files() -> Result<(), Box<dyn Error>> {
        let directory = directory_of_pages()?;
        let pages = Pages::open(directory.path())?.ok_or("no pages")?;
        for path in [
            "/_app/../../shell.json",
            "/_app/%2e%2e/%2e%2e/shell.json",
            "/_app/..%2f..%2fshell.json",
            "/_app/%2Fetc/passwd",
            "/_app/%00",
            "/_app/%ff",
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
        assert!(Pages::open(&nowhere)?.is_none());

        let description = directory.path().join("shell.json");
        for (content, expected) in [
            ("{", "does not describe the pages"),
            (r#"{"documentRoutes":[]}"#, "does not describe the pages"),
            (
                r#"{"contentSecurityPolicy":"a\nb","documentRoutes":[]}"#,
                "is no header",
            ),
        ] {
            fs::write(&description, content)?;
            let error = Pages::open(directory.path()).err().ok_or("it opened")?.to_string();
            assert!(error.contains(expected), "{error}");
        }
        fs::remove_file(&description)?;
        let error = Pages::open(directory.path()).err().ok_or("it opened")?.to_string();
        assert!(error.starts_with("The pages cannot be read: "), "{error}");
        Ok(())
    }
}
