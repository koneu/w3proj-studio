//! GameCache: an open of the game's storage under way holds no lookup (the fast transfer's), only other opens.
#![cfg(unix)]

use std::io::Write;
use std::sync::{mpsc, Arc};
use std::time::Duration;

#[test]
fn a_lookup_doesnt_wait_for_an_open_under_way() {
    let dir = std::env::temp_dir().join(format!("w3proj-gamecache-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // A pipe for .build.info: the open waits on it until something writes to it.
    let fifo = dir.join(".build.info");
    assert!(std::process::Command::new("mkfifo").arg(&fifo).status().unwrap().success());
    let install = dir.to_string_lossy().into_owned();
    let cache = Arc::new(backend::GameCache::default());
    let opener = {
        let (cache, install) = (cache.clone(), install.clone());
        std::thread::spawn(move || cache.get(&install).map(|_| ()))
    };
    std::thread::sleep(Duration::from_millis(300));
    let waiting = !opener.is_finished();
    let (tx, rx) = mpsc::channel();
    {
        let (cache, install) = (cache.clone(), install.clone());
        std::thread::spawn(move || {
            let _ = tx.send(cache.current(&install).is_none());
        });
    }
    let answered = rx.recv_timeout(Duration::from_secs(5));
    // The open goes on whatever happened: a .build.info that names no product fails it.
    std::fs::OpenOptions::new().write(true).open(&fifo).unwrap().write_all(b"nothing\n").unwrap();
    assert!(opener.join().unwrap().is_err(), "a .build.info without the product opens nothing");
    assert!(waiting, "the open was under way when the lookup was asked (control)");
    assert_eq!(answered, Ok(true), "the lookup waited for the open under way");
    std::fs::remove_dir_all(&dir).unwrap();
}
