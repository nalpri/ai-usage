//! Connections on which nothing moves. Each holds a descriptor, and what was read of a request.

use std::future::Future as _;
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::task::{Context, Poll, ready};
use std::time::Duration;

use axum::extract::connect_info::Connected;
use axum::serve::{IncomingStream, Listener};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{Instant, Sleep, sleep};

/// How long a connection may stay open with nothing moving on it.
pub(crate) const IDLE: Duration = Duration::from_secs(45);

/// Closes each connection on which no byte came or went for `limit`: between two requests, within one, and while its
/// answer is awaited, unless that one [holds](ClientConnection::hold) it. A stream of events has to send something more
/// often than that.
///
/// Nobody looks at a connection whose next request came before the answer to this one. So this ends no work, except for the
/// read of a history that takes longer: it is given up with its connection, as in the other server. Whatever else may last
/// has an end of its own.
pub(crate) struct IdleListener {
    pub(crate) limit: Duration,
    pub(crate) listener: TcpListener,
}

impl Listener for IdleListener {
    type Io = Watched;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        let (stream, address) = Listener::accept(&mut self.listener).await;
        let watched = Watched {
            connection: ClientConnection::default(),
            end: Box::pin(sleep(self.limit)),
            limit: self.limit,
            stream,
        };
        (watched, address)
    }

    fn local_addr(&self) -> io::Result<Self::Addr> {
        self.listener.local_addr()
    }
}

/// The connection that a request came on.
#[derive(Clone, Default)]
pub(crate) struct ClientConnection {
    holds: Arc<AtomicUsize>,
}

/// Keeps a connection open for as long as it is there.
pub(crate) struct Held(ClientConnection);

impl ClientConnection {
    /// For an answer that waits for the engine. That one does a thing after the other and may be at a long one, so the wait
    /// has an end of its own, which can come later than the one of an idle connection. So has a wait for another program that
    /// is at the files of a Skill.
    pub(crate) fn hold(&self) -> Held {
        self.holds.fetch_add(1, Ordering::Relaxed);
        Held(self.clone())
    }

    fn is_held(&self) -> bool {
        self.holds.load(Ordering::Relaxed) > 0
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        self.0.holds.fetch_sub(1, Ordering::Relaxed);
    }
}

impl Connected<IncomingStream<'_, IdleListener>> for ClientConnection {
    fn connect_info(stream: IncomingStream<'_, IdleListener>) -> Self {
        stream.io().connection.clone()
    }
}

pub(crate) struct Watched {
    connection: ClientConnection,
    /// When the connection ends if nothing moves before.
    end: Pin<Box<Sleep>>,
    limit: Duration,
    stream: TcpStream,
}

impl Watched {
    fn watch<T>(&mut self, context: &mut Context<'_>, moved: Poll<io::Result<T>>) -> Poll<io::Result<T>> {
        if moved.is_ready() {
            self.end.as_mut().reset(Instant::now() + self.limit);
            return moved;
        }
        loop {
            ready!(self.end.as_mut().poll(context));
            if !self.connection.is_held() {
                return Poll::Ready(Err(io::ErrorKind::TimedOut.into()));
            }
            self.end.as_mut().reset(Instant::now() + self.limit);
        }
    }
}

impl AsyncRead for Watched {
    fn poll_read(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let read = Pin::new(&mut self.stream).poll_read(context, buffer);
        self.watch(context, read)
    }
}

impl AsyncWrite for Watched {
    fn poll_write(mut self: Pin<&mut Self>, context: &mut Context<'_>, buffer: &[u8]) -> Poll<io::Result<usize>> {
        let written = Pin::new(&mut self.stream).poll_write(context, buffer);
        self.watch(context, written)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffers: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        let written = Pin::new(&mut self.stream).poll_write_vectored(context, buffers);
        self.watch(context, written)
    }

    fn is_write_vectored(&self) -> bool {
        self.stream.is_write_vectored()
    }

    fn poll_flush(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(context)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(context)
    }
}

#[cfg(test)]
mod tests {
    use axum::Router;
    use axum::extract::ConnectInfo;
    use axum::routing::{get, post};
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    use tokio::time::timeout;

    use super::*;

    const LIMIT: Duration = Duration::from_millis(300);

    async fn connect() -> TcpStream {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let late = async || {
            sleep(LIMIT * 3).await;
            "late"
        };
        let application = Router::new()
            .route("/", post(async |body: String| body))
            .route("/late", get(late))
            .route(
                "/held",
                get(async move |ConnectInfo(connection): ConnectInfo<ClientConnection>| {
                    let _held = connection.hold();
                    late().await
                }),
            )
            .into_make_service_with_connect_info::<ClientConnection>();
        let listener = IdleListener { limit: LIMIT, listener };
        tokio::spawn(axum::serve(listener, application).into_future());
        TcpStream::connect(address).await.unwrap()
    }

    /// What the server says before it closes the connection, which it must do within ten times the limit.
    async fn until_closed(connection: &mut TcpStream) -> String {
        let mut said = Vec::new();
        // The close of a connection with bytes left to read is a reset.
        let _closed = timeout(LIMIT * 10, connection.read_to_end(&mut said))
            .await
            .expect("the connection stays open");
        String::from_utf8(said).unwrap()
    }

    #[tokio::test]
    async fn a_connection_is_closed_when_nothing_moves_on_it() {
        for sent in [
            "",
            "POST / HTTP/1.1\r\nhost: loc",
            "POST / HTTP/1.1\r\nhost: localhost\r\ncontent-length: 9\r\n\r\nhalf",
            "GET /late HTTP/1.1\r\nhost: localhost\r\n\r\n",
        ] {
            let mut connection = connect().await;
            connection.write_all(sent.as_bytes()).await.unwrap();
            assert!(!until_closed(&mut connection).await.contains("200 OK"), "{sent}");
        }
    }

    /// It is as idle as any other afterwards.
    #[tokio::test]
    async fn a_connection_that_is_held_is_closed_after_its_answer() {
        let mut connection = connect().await;
        connection
            .write_all(b"GET /held HTTP/1.1\r\nhost: localhost\r\n\r\n")
            .await
            .unwrap();
        let said = until_closed(&mut connection).await;
        assert!(said.starts_with("HTTP/1.1 200 OK") && said.ends_with("late"), "{said}");
    }

    #[tokio::test]
    async fn a_connection_that_moves_goes_on_past_the_limit() {
        let mut connection = connect().await;
        connection
            .write_all(b"POST / HTTP/1.1\r\nhost: localhost\r\ncontent-length: 8\r\n\r\n")
            .await
            .unwrap();
        for _ in 0..8 {
            tokio::time::sleep(LIMIT / 4).await;
            connection.write_all(b"a").await.unwrap();
        }
        let said = until_closed(&mut connection).await;
        assert!(
            said.starts_with("HTTP/1.1 200 OK") && said.ends_with("aaaaaaaa"),
            "{said}"
        );
    }
}
