//! The backend's commands by domain; `lib.rs` registers them, `scoped.rs` holds the path-taking ones to the scope.

pub(crate) mod codecs;
pub(crate) mod config;
pub(crate) mod fs;
pub(crate) mod game;
pub(crate) mod git;
pub(crate) mod launch;
pub(crate) mod memory;
pub(crate) mod merge;
pub(crate) mod objects;
pub(crate) mod project;
pub(crate) mod recording;
pub(crate) mod replay;
pub(crate) mod terrain;
pub(crate) mod triggers;

/// Tests: whether `call` waits while `backend::triggers::hold_writes` is held (as by a pack reading the project), and
/// returns once it is released. `call` runs on another thread; whatever it returns (an error too) counts as done.
#[cfg(test)]
pub(crate) fn waits_while_a_pack_reads(call: impl FnOnce() + Send + 'static) -> bool {
    use std::time::Duration;
    let (tx, rx) = std::sync::mpsc::channel();
    let held = backend::triggers::hold_writes();
    std::thread::spawn(move || {
        call();
        let _ = tx.send(());
    });
    let waited = rx.recv_timeout(Duration::from_millis(300)).is_err();
    drop(held);
    // Control: once released, it runs (other tests may hold the lock a while).
    let done = !waited || rx.recv_timeout(Duration::from_secs(60)).is_ok();
    assert!(done, "the call never ran after the lock was released");
    waited
}
