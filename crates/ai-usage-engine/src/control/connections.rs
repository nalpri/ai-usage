//! The connections of the control server. Whoever is on this machine can open one, with or without the token, so each one
//! has an end and there are only so many of them.

use std::convert::Infallible;
use std::io;
use std::net::{IpAddr, Ipv4Addr};
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll, ready};
use std::time::Duration;

use axum::body::Body;
use axum::extract::Request;
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tokio::time::{Sleep, sleep};
use tokio_util::sync::CancellationToken;

use super::Control;

/// Twice as many as can follow the events.
pub(super) const CONNECTIONS: usize = 128;
/// How long a client may take to say what it asks, and may keep a connection on which it asks nothing. The TypeScript
/// engine closes those as soon.
const HEADERS: Duration = Duration::from_secs(10);
/// How long a client may leave what it was sent unread. Something is sent to a follower more often than that.
const UNREAD: Duration = Duration::from_secs(30);
/// The most that is kept of what a connection says, and of what it was not sent yet.
const BUFFER: usize = 64 * 1024;
/// A host without a free descriptor refuses every connection until one is closed.
const AFTER_A_FAILURE: Duration = Duration::from_millis(100);

/// Answers until `closing`, then lets the open requests end. Every connection ends with this future.
pub(super) async fn serve(listener: TcpListener, control: Arc<Control>, closing: CancellationToken) {
    let places = Arc::new(Semaphore::new(CONNECTIONS));
    let mut connections = JoinSet::new();
    loop {
        let accepted = tokio::select! {
            biased;
            () = closing.cancelled() => break,
            Some(_) = connections.join_next() => continue,
            accepted = listener.accept() => accepted,
        };
        let Ok((stream, peer)) = accepted else {
            sleep(AFTER_A_FAILURE).await;
            continue;
        };
        // One too many is closed at once, or it would keep those behind it waiting.
        let Ok(place) = Arc::clone(&places).try_acquire_owned() else {
            continue;
        };
        let connection = answer_on(stream, peer.ip(), Arc::clone(&control), closing.clone());
        connections.spawn(async move {
            connection.await;
            drop(place);
        });
    }
    drop(listener);
    while connections.join_next().await.is_some() {}
}

pub(super) async fn answer_on(
    stream: impl AsyncRead + AsyncWrite + Unpin,
    peer: IpAddr,
    control: Arc<Control>,
    closing: CancellationToken,
) {
    let is_local = peer == Ipv4Addr::LOCALHOST;
    let answers = service_fn(move |request: Request<Incoming>| {
        let control = Arc::clone(&control);
        async move { Ok::<_, Infallible>(control.respond(is_local, request.map(Body::new)).await) }
    });
    let connection = http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(HEADERS)
        .max_buf_size(BUFFER)
        .serve_connection(TokioIo::new(Read::new(stream)), answers);
    let mut connection = std::pin::pin!(connection);
    // A client that breaks off, or is too slow, is owed nothing.
    tokio::select! {
        _ended = connection.as_mut() => return,
        () = closing.cancelled() => connection.as_mut().graceful_shutdown(),
    }
    drop(connection.await);
}

/// A connection that ends when its client leaves what it was sent unread for too long.
struct Read<S> {
    stream: S,
    /// Runs while something waits to be read.
    end: Option<Pin<Box<Sleep>>>,
}

impl<S> Read<S> {
    fn new(stream: S) -> Self {
        Self { stream, end: None }
    }

    fn watch<T>(&mut self, context: &mut Context<'_>, sent: Poll<io::Result<T>>) -> Poll<io::Result<T>> {
        if sent.is_ready() {
            self.end = None;
            return sent;
        }
        let end = self.end.get_or_insert_with(|| Box::pin(sleep(UNREAD)));
        ready!(end.as_mut().poll(context));
        Poll::Ready(Err(io::ErrorKind::TimedOut.into()))
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for Read<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_read(context, buffer)
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Read<S> {
    fn poll_write(mut self: Pin<&mut Self>, context: &mut Context<'_>, buffer: &[u8]) -> Poll<io::Result<usize>> {
        let sent = Pin::new(&mut self.stream).poll_write(context, buffer);
        self.watch(context, sent)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffers: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        let sent = Pin::new(&mut self.stream).poll_write_vectored(context, buffers);
        self.watch(context, sent)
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
