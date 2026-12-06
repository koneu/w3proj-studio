//! The app's end of the MCP bridge (see `w3proj mcp`): a named pipe on Windows, a Unix socket
//! elsewhere (w3proj::mcp_pipe_name), open only while the server is on. Each connection is one
//! request. It goes to the webview, where the tools live, and the answer comes back through
//! `mcp_respond`. The pipe takes no remote clients, and its default access lets only this user
//! (and administrators) write to it; the socket is made for this user alone (mode 0600, in their
//! own runtime folder).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::mpsc;

use crate::CmdResult;

/// A tool may open a map first. Everything else is answered at once, or the webview isn't there.
const CALL_LIMIT: Duration = Duration::from_secs(120);
const QUICK_LIMIT: Duration = Duration::from_secs(5);
/// After a connection couldn't be taken, before the next try.
const ACCEPT_PAUSE: Duration = Duration::from_millis(100);

/// What the webview says about a request: a notification on the way (a long tool's progress), or the answer.
enum Said {
    Note(String),
    Reply(String),
}

#[derive(Default)]
struct Shared {
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, mpsc::UnboundedSender<Said>>>,
    server: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

#[derive(Default, Clone)]
pub struct Mcp(Arc<Shared>);

impl Mcp {
    /// The page's process ended (pagecrash.rs): whoever waits for an answer of it is told now, not at the time limit.
    pub fn page_ended(&self) {
        self.0.waiting.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

/// Waits for the webview's answer until `until`; None when none came. Its notes on the way go to `out`, a line each,
/// when the bridge reads them (`streams`); a note never holds the answer back, and one with a line break in it (which
/// the bridge would take for two lines) is dropped.
async fn relay<W: tokio::io::AsyncWrite + Unpin>(wait: &mut mpsc::UnboundedReceiver<Said>, until: tokio::time::Instant, streams: bool, out: &mut W) -> Option<String> {
    use tokio::io::AsyncWriteExt;
    loop {
        match tokio::time::timeout_at(until, wait.recv()).await {
            Ok(Some(Said::Reply(reply))) => return Some(reply),
            Ok(Some(Said::Note(note))) => {
                // A client that hung up misses the answer too; the tool still ends its work.
                if streams && !note.contains('\n') {
                    let _ = out.write_all(note.as_bytes()).await;
                    let _ = out.write_all(b"\n").await;
                    let _ = out.flush().await;
                }
            }
            _ => return None,
        }
    }
}

/// Hands one request to the webview and waits for the answer; a late answer is dropped. What the webview says on the
/// way (a long tool's progress, one line each) goes to `out` as it comes, but only for a bridge that reads more than
/// one line: it marks such a request with `w3progress` (an older bridge takes the first line for the answer). A note
/// doesn't move the time limit: the webview's clock sends them, whether or not the tool gets anywhere.
struct AskGuard {
    app: AppHandle,
    mcp: Mcp,
    key: u64,
}

impl Drop for AskGuard {
    fn drop(&mut self) {
        self.mcp.0.waiting.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.key);
        tauri::Manager::state::<crate::scope::Scope>(&self.app).end_call(self.key);
    }
}

async fn ask<W: tokio::io::AsyncWrite + Unpin>(app: &AppHandle, mcp: &Mcp, line: &str, out: &mut W) -> String {
    let request: Value = serde_json::from_str(line).unwrap_or(Value::Null);
    let limit = if request["method"] == "tools/call" { CALL_LIMIT } else { QUICK_LIMIT };
    let streams = request["w3progress"] == true;
    let key = mcp.0.next.fetch_add(1, Ordering::Relaxed);
    // The paths an AI client names in a tool's path arguments (import_file's source, new_map's folder: scope::MCP_PATHS)
    // come into what the page may reach on disk (scope.rs) until this call is answered: the client is a program of this
    // user on this computer. A whole drive or the home folder as a new map's folder isn't let in.
    let scope = tauri::Manager::state::<crate::scope::Scope>(app);
    let (said, mut wait) = mpsc::unbounded_channel();
    mcp.0.waiting.lock().unwrap_or_else(|e| e.into_inner()).insert(key, said);
    let _guard = AskGuard { app: app.clone(), mcp: Mcp(mcp.0.clone()), key };
    if request["method"] == "tools/call" {
        let home = tauri::Manager::path(app).home_dir().ok();
        for (path, kind) in crate::scope::declared_paths(&request) {
            let _ = scope.grant_call(key, &path, kind, home.as_deref());
        }
    }
    // Looked at after the request was listed as waiting: a page that ends from here on ends the wait (`page_ended`).
    let up = || tauri::Manager::state::<crate::pagecrash::PageCrash>(app).up();
    let sent = up() && app.emit("w3://mcp-request", json!({ "key": key, "message": line })).is_ok();
    let until = tokio::time::Instant::now() + limit;
    let reply = if sent { relay(&mut wait, until, streams, out).await } else { None };
    drop(_guard);
    reply.unwrap_or_else(|| {
        let message = if up() { "W3Proj Studio didn't answer in time." } else { "W3Proj Studio has crashed; its window asks whether to load it again. Nothing is answered until then." };
        let error = json!({ "code": -32000, "message": message });
        json!({ "jsonrpc": "2.0", "id": request["id"], "error": error }).to_string()
    })
}

/// Longer requests aren't read: they carry a tool's name and a few arguments.
const REQUEST_LIMIT: u64 = 1 << 20;

/// One connection, one request: a line in, the answer's line out.
async fn connection<S: tokio::io::AsyncRead + tokio::io::AsyncWrite>(app: AppHandle, mcp: Mcp, stream: S) -> std::io::Result<()> {
    serve_one(stream, |line, mut write| async move {
        let reply = ask(&app, &mcp, &line, &mut write).await;
        (reply, write)
    })
    .await
}

/// How long a connection may take to send its request line: the bridge writes it at once, so a connection that sends
/// nothing (or trickles) is dropped instead of being held open for good.
const REQUEST_IDLE: Duration = Duration::from_secs(30);

/// The work of `connection`, with the webview's part (`ask`: the request's line and where notes go, to its answer)
/// handed in. A request longer than REQUEST_LIMIT isn't handed on cut off: it's answered as invalid at once.
async fn serve_one<S, F, Fut>(stream: S, ask: F) -> std::io::Result<()>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite,
    F: FnOnce(String, tokio::io::WriteHalf<S>) -> Fut,
    Fut: std::future::Future<Output = (String, tokio::io::WriteHalf<S>)>,
{
    serve_one_within(stream, ask, REQUEST_IDLE).await
}

async fn serve_one_within<S, F, Fut>(stream: S, ask: F, idle: Duration) -> std::io::Result<()>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite,
    F: FnOnce(String, tokio::io::WriteHalf<S>) -> Fut,
    Fut: std::future::Future<Output = (String, tokio::io::WriteHalf<S>)>,
{
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    let (read, write) = tokio::io::split(stream);
    let mut read = BufReader::new(read.take(REQUEST_LIMIT));
    let mut line = String::new();
    match tokio::time::timeout(idle, read.read_line(&mut line)).await {
        Err(_) => return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "no request line in time")),
        Ok(read) => {
            if read? == 0 {
                return Ok(());
            }
        }
    }
    let too_long = !line.ends_with('\n') && read.get_ref().limit() == 0;
    let (reply, mut write) = if too_long {
        let error = json!({ "code": -32600, "message": format!("The request is longer than {REQUEST_LIMIT} bytes, so it wasn't read.") });
        (json!({ "jsonrpc": "2.0", "id": null, "error": error }).to_string(), write)
    } else {
        ask(line.trim_end().to_owned(), write).await
    };
    write.write_all(reply.as_bytes()).await?;
    write.write_all(b"\n").await?;
    write.flush().await?;
    // Closing now could cut off a big answer (a screenshot): the client hangs up first. What it still sends (the rest
    // of a request too long to read) is read past, or a client still writing it would never get to the answer.
    let mut rest = read.into_inner().into_inner();
    let _ = tokio::time::timeout(Duration::from_secs(30), async {
        let mut buf = [0u8; 8192];
        while matches!(rest.read(&mut buf).await, Ok(n) if n > 0) {}
    })
    .await;
    Ok(())
}

#[cfg(test)]
mod serve_one_tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    /// Sends `request` over a connection served by `serve_one` and gives the answer's line, and what `ask` was given.
    fn exchange(request: Vec<u8>) -> (String, Option<String>) {
        tauri::async_runtime::block_on(async move {
            let (client, server) = tokio::io::duplex(64 * 1024);
            let asked = Arc::new(Mutex::new(None));
            let seen = asked.clone();
            let served = tokio::spawn(serve_one(server, move |line, write| async move {
                *seen.lock().unwrap() = Some(line.clone());
                (format!("answer to {} bytes", line.len()), write)
            }));
            let (read, mut write) = tokio::io::split(client);
            write.write_all(&request).await.unwrap();
            let mut answer = String::new();
            BufReader::new(read).read_line(&mut answer).await.unwrap();
            drop(write);
            served.await.unwrap().unwrap();
            let asked = asked.lock().unwrap().take();
            (answer.trim_end().to_owned(), asked)
        })
    }

    #[test]
    fn a_request_is_handed_on_whole() {
        assert_eq!(exchange(b"{\"id\":1}\n".to_vec()), ("answer to 8 bytes".into(), Some("{\"id\":1}".into())));
    }

    #[test]
    fn a_request_too_long_to_read_is_answered_as_invalid_not_handed_on_cut_off() {
        let mut long = vec![b'a'; REQUEST_LIMIT as usize + 100];
        long.push(b'\n');
        let (answer, asked) = exchange(long);
        assert_eq!(asked, None, "nothing cut off reaches the webview");
        let answer: Value = serde_json::from_str(&answer).unwrap();
        assert_eq!(answer["error"]["code"], -32600);
    }

    #[test]
    fn a_connection_that_sends_no_request_is_dropped_after_the_idle_limit() {
        tauri::async_runtime::block_on(async {
            let (client, server) = tokio::io::duplex(1024);
            let served = serve_one_within(server, |line, write| async move { (line, write) }, Duration::from_millis(50));
            let got = tokio::time::timeout(Duration::from_secs(5), served).await.expect("serve_one held the silent connection");
            assert_eq!(got.unwrap_err().kind(), std::io::ErrorKind::TimedOut);
            drop(client);
        });
    }
}

#[cfg(test)]
mod relay_tests {
    use super::*;

    fn run(said: Vec<Said>, streams: bool, wait_ms: u64) -> (Option<String>, String) {
        tauri::async_runtime::block_on(async {
            let (tx, mut rx) = mpsc::unbounded_channel();
            for s in said {
                tx.send(s).unwrap();
            }
            let mut out = Vec::new();
            let until = tokio::time::Instant::now() + Duration::from_millis(wait_ms);
            let reply = relay(&mut rx, until, streams, &mut out).await;
            (reply, String::from_utf8(out).unwrap())
        })
    }

    #[test]
    fn a_tools_progress_goes_out_before_its_answer_to_a_bridge_that_reads_it() {
        let said = || vec![Said::Note("one".into()), Said::Note("two\nlines".into()), Said::Note("three".into()), Said::Reply("done".into())];
        assert_eq!(run(said(), true, 1000), (Some("done".into()), "one\nthree\n".into()));
        // An older bridge takes the first line for the answer: it gets the answer alone.
        assert_eq!(run(said(), false, 1000), (Some("done".into()), String::new()));
    }

    #[test]
    fn progress_doesnt_stand_for_an_answer_that_never_comes() {
        assert_eq!(run(vec![Said::Note("still working".into())], true, 50), (None, "still working\n".into()));
    }

    /// Whether a wait for the page's answer ended before its time limit; `crash`: the page's process ends meanwhile.
    fn wait_is_cut_short(crash: bool) -> bool {
        tauri::async_runtime::block_on(async {
            let mcp = Mcp::default();
            let (said, mut wait) = mpsc::unbounded_channel();
            mcp.0.waiting.lock().unwrap().insert(1, said);
            if crash {
                mcp.page_ended();
            }
            let limit = Duration::from_secs(if crash { 60 } else { 1 });
            let start = tokio::time::Instant::now();
            assert_eq!(relay(&mut wait, start + limit, true, &mut Vec::new()).await, None);
            start.elapsed() < limit
        })
    }

    #[test]
    fn a_page_that_crashed_isnt_waited_for() {
        assert!(wait_is_cut_short(true));
        assert!(!wait_is_cut_short(false), "control: a page that is there is");
    }
}

#[cfg(windows)]
mod pipe {
    use super::*;
    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

    /// One instance of the pipe, for this user alone (w3proj::pipe_sddl): the default descriptor would let other
    /// users connect and hold connections. Refused when this user's SID can't be read.
    fn instance(first: bool) -> std::io::Result<NamedPipeServer> {
        let sid = w3proj::winsec::own_sid().ok_or_else(|| std::io::Error::new(std::io::ErrorKind::PermissionDenied, "this user's SID couldn't be read"))?;
        let descriptor = w3proj::winsec::Descriptor::from_sddl(&w3proj::pipe_sddl(&sid))?;
        let mut attrs = windows_sys::Win32::Security::SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<windows_sys::Win32::Security::SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.as_ptr(),
            bInheritHandle: 0,
        };
        let options = ServerOptions::new().first_pipe_instance(first).reject_remote_clients(true).clone();
        // SAFETY: `attrs` and the descriptor it points at live until the call returns; the pipe keeps its own copy.
        unsafe { options.create_with_security_attributes_raw(w3proj::pipe_name_for(&sid), (&mut attrs as *mut windows_sys::Win32::Security::SECURITY_ATTRIBUTES).cast()) }
    }

    /// Serves until aborted. Fails at once if another copy of the app has the pipe.
    pub fn start(app: AppHandle, mcp: Mcp) -> std::io::Result<tauri::async_runtime::JoinHandle<()>> {
        let mut next = instance(true)?;
        Ok(tauri::async_runtime::spawn(async move {
            loop {
                // A client gone before it was taken spoils this instance, not the server: a new one takes its place,
                // made before the old one goes so the pipe's name stays there. Ending here would leave the server
                // "on" and answering nothing.
                if next.connect().await.is_err() {
                    match instance(false) {
                        Ok(fresh) => next = fresh,
                        Err(_) => tokio::time::sleep(ACCEPT_PAUSE).await,
                    }
                    continue;
                }
                let following = loop {
                    match instance(false) {
                        Ok(following) => break following,
                        Err(_) => tokio::time::sleep(ACCEPT_PAUSE).await,
                    }
                };
                let (app, mcp) = (app.clone(), mcp.clone());
                let client = std::mem::replace(&mut next, following);
                tauri::async_runtime::spawn(async move {
                    let _ = connection(app, mcp, client).await;
                });
            }
        }))
    }
}

#[cfg(unix)]
mod pipe {
    use super::*;
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    use std::path::Path;

    /// The socket, for this user alone, in a folder that is theirs alone (made with mode 0700 when it's the
    /// temp-folder fallback; refused when it belongs to someone else or others can open it). A socket left by an
    /// app that ended without closing it is replaced; one that answers belongs to another running copy, and this
    /// one doesn't take over. Nothing but a socket is ever removed.
    pub fn bind(path: &Path) -> std::io::Result<std::os::unix::net::UnixListener> {
        use std::os::unix::fs::FileTypeExt;
        let denied = |msg: String| std::io::Error::new(std::io::ErrorKind::PermissionDenied, msg);
        // A socket's path has room for 107 bytes (sun_path); the system's own message for more says little.
        if path.as_os_str().len() > 107 {
            let msg = format!("the socket's path is longer than the system allows (107 bytes): {}. Set XDG_RUNTIME_DIR to a shorter folder.", path.display());
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, msg));
        }
        let dir = path.parent().ok_or_else(|| denied(format!("no folder for {}", path.display())))?;
        if !dir.exists() {
            std::fs::DirBuilder::new().mode(0o700).create(dir)?;
        }
        w3proj::private_dir(dir).map_err(|e| denied(format!("the MCP socket's folder isn't safe to use: {e}")))?;
        if let Ok(meta) = std::fs::symlink_metadata(path) {
            if !meta.file_type().is_socket() {
                return Err(denied(format!("{} is there and isn't a socket; it was left as it is", path.display())));
            }
            if std::os::unix::net::UnixStream::connect(path).is_ok() {
                return Err(std::io::Error::new(std::io::ErrorKind::AddrInUse, "another copy of W3Proj Studio is already serving MCP"));
            }
            std::fs::remove_file(path)?;
        }
        let listener = std::os::unix::net::UnixListener::bind(path)?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        listener.set_nonblocking(true)?;
        Ok(listener)
    }

    /// Serves until aborted; the socket file goes when the server stops (see `mcp_serve`).
    pub fn start(app: AppHandle, mcp: Mcp) -> std::io::Result<tauri::async_runtime::JoinHandle<()>> {
        let listener = bind(Path::new(&w3proj::mcp_pipe_name()))?;
        let me = w3proj::own_uid();
        Ok(tauri::async_runtime::spawn(async move {
            let Ok(listener) = tokio::net::UnixListener::from_std(listener) else { return };
            accept_loop(
                || listener.accept(),
                |(stream, _): (tokio::net::UnixStream, _)| {
                    // Only this user's processes are answered, whatever the folder lets through.
                    if me.is_none() || stream.peer_cred().ok().map(|c| c.uid()) != me {
                        return;
                    }
                    let (app, mcp) = (app.clone(), mcp.clone());
                    tauri::async_runtime::spawn(async move {
                        let _ = connection(app, mcp, stream).await;
                    });
                },
            )
            .await;
        }))
    }

    /// Hands each connection to `serve` until aborted. A failed accept (out of file handles, a client gone before it
    /// was taken) doesn't end the server, which would stay "on" and answer nothing: it tries again after a pause.
    pub(super) async fn accept_loop<T, Fut>(mut accept: impl FnMut() -> Fut, mut serve: impl FnMut(T))
    where
        Fut: std::future::Future<Output = std::io::Result<T>>,
    {
        loop {
            match accept().await {
                Ok(client) => serve(client),
                Err(_) => tokio::time::sleep(ACCEPT_PAUSE).await,
            }
        }
    }

    /// Removes the socket file after the server stopped, so a client finds nothing rather than a dead socket.
    pub fn stopped() {
        let _ = std::fs::remove_file(w3proj::mcp_pipe_name());
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn folder(name: &str, mode: u32) -> std::path::PathBuf {
            let dir = std::env::temp_dir().join(format!("w3proj-mcp-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(mode)).unwrap();
            dir
        }

        #[test]
        fn the_folder_must_be_this_users_alone() {
            let open = folder("open", 0o755);
            let e = bind(&open.join("s.sock")).unwrap_err();
            assert_eq!(e.kind(), std::io::ErrorKind::PermissionDenied, "{e}");
            assert!(!open.join("s.sock").exists(), "nothing is made in a folder others can open");
            std::fs::remove_dir_all(&open).unwrap();
            // A missing folder (the temp-folder fallback) is made, for this user alone.
            let parent = folder("parent", 0o700);
            let made = parent.join("w3proj-studio-x");
            let _listener = bind(&made.join("s.sock")).unwrap();
            assert_eq!(std::fs::metadata(&made).unwrap().permissions().mode() & 0o777, 0o700);
            std::fs::remove_dir_all(&parent).unwrap();
        }

        #[test]
        fn a_failed_accept_doesnt_end_the_server() {
            let served = tauri::async_runtime::block_on(async {
                let mut tries = vec![Err(std::io::Error::other("EMFILE")), Ok(1), Err(std::io::ErrorKind::ConnectionAborted.into()), Ok(2)].into_iter();
                let mut served = Vec::new();
                let accept = || {
                    let next = tries.next();
                    async move {
                        match next {
                            Some(r) => r,
                            None => std::future::pending().await,
                        }
                    }
                };
                let _ = tokio::time::timeout(Duration::from_secs(1), accept_loop(accept, |n: i32| served.push(n))).await;
                served
            });
            assert_eq!(served, vec![1, 2]);
        }

        #[test]
        fn a_file_that_isnt_a_socket_is_never_removed() {
            let dir = folder("file", 0o700);
            std::fs::write(dir.join("s.sock"), "someone's data").unwrap();
            assert_eq!(bind(&dir.join("s.sock")).unwrap_err().kind(), std::io::ErrorKind::PermissionDenied);
            assert_eq!(std::fs::read_to_string(dir.join("s.sock")).unwrap(), "someone's data");
            std::fs::remove_dir_all(&dir).unwrap();
        }

        #[test]
        fn a_live_socket_is_kept_and_a_dead_one_replaced() {
            let dir = folder("sock", 0o700);
            let path = dir.join("s.sock");
            let first = bind(&path).unwrap();
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600, "for this user alone");
            assert_eq!(bind(&path).unwrap_err().kind(), std::io::ErrorKind::AddrInUse, "another copy serves");
            drop(first);
            // The file is still there, but nothing answers: it's replaced.
            assert!(path.exists());
            let _second = bind(&path).unwrap();
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }
}

#[cfg(not(any(windows, unix)))]
mod pipe {
    use super::*;
    pub fn start(_: AppHandle, _: Mcp) -> std::io::Result<tauri::async_runtime::JoinHandle<()>> {
        Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "the MCP server doesn't run on this system"))
    }
}

/// Opens or closes the pipe.
#[tauri::command]
pub async fn mcp_serve(app: AppHandle, state: State<'_, Mcp>, enabled: bool) -> CmdResult<()> {
    let mcp = state.inner().clone();
    let mut server = mcp.0.server.lock().unwrap();
    if !enabled {
        if let Some(running) = server.take() {
            running.abort();
            #[cfg(unix)]
            pipe::stopped();
        }
    } else if server.is_none() {
        let started = pipe::start(app, mcp.clone()).map_err(|e| {
            // Windows: ERROR_ACCESS_DENIED / ERROR_PIPE_BUSY when another copy has the pipe.
            let taken = if cfg!(windows) { matches!(e.raw_os_error(), Some(5) | Some(231)) } else { e.kind() == std::io::ErrorKind::AddrInUse };
            if taken { "another copy of W3Proj Studio is already serving MCP".to_string() } else { e.to_string() }
        })?;
        *server = Some(started);
    }
    Ok(())
}

/// The webview's answer to a request.
#[tauri::command]
pub fn mcp_respond(state: State<'_, Mcp>, key: u64, message: String) {
    if let Some(waiting) = state.0.waiting.lock().unwrap().remove(&key) {
        let _ = waiting.send(Said::Reply(message));
    }
}

/// A notification of the webview about a request it hasn't answered yet (a long tool's progress).
#[tauri::command]
pub fn mcp_progress(state: State<'_, Mcp>, key: u64, message: String) {
    if let Some(waiting) = state.0.waiting.lock().unwrap().get(&key) {
        let _ = waiting.send(Said::Note(message));
    }
}

pub const NO_BRIDGE: &str = "There's no w3proj (w3proj.exe on Windows) next to this program, or it's from before MCP. Build it with: cargo build --release -p w3proj-cli";

/// The bridge next to this program, for the client setup; None if it isn't there or can't serve:
/// an older build has no `mcp` command, and a client would only say the server failed. In `blocking`: it starts the
/// bridge to ask it.
#[tauri::command]
pub async fn mcp_bridge_path() -> CmdResult<Option<String>> {
    crate::blocking(|| Ok(bridge_path())).await
}

/// `mcp_bridge_path`'s answer; blocks while the bridge answers.
pub fn bridge_path() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let bridge = exe.parent()?.join(if cfg!(windows) { "w3proj.exe" } else { "w3proj" });
    let mut asks = std::process::Command::new(&bridge);
    asks.args(["mcp", "--help"]);
    backend::tools::no_window(&mut asks);
    asks.output().ok()?.status.success().then(|| bridge.to_string_lossy().into_owned())
}
