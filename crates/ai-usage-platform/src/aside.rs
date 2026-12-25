//! Waiting at the end of a program without a deaf ear for the signals.

/// Does what blocks for a moment, on a thread that is none of the runtime: the runtime would wait for it as well when a
/// second signal ends the program.
pub(crate) async fn aside(wait: impl Fn() + Clone + Send + 'static) {
    let (tell, told) = tokio::sync::oneshot::channel();
    let waiting = wait.clone();
    let waiting = std::thread::Builder::new().spawn(move || {
        waiting();
        // Nobody listens after a second signal.
        let _is_told = tell.send(());
    });
    match waiting {
        // It only ends without a word when the thread did.
        Ok(_) => drop(told.await),
        // The machine has no thread left. What has to be done is worth more than the signal.
        Err(_) => wait(),
    }
}
