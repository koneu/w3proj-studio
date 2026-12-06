//! The page's end without the app's: the web view runs the page in a process of its own, which can crash (in the
//! graphics driver with the graphics memory full, for one) while this process goes on with an empty window. The system's
//! signal says so (`watch`), the user is asked in a native dialog whether to load the page again or to quit, and a
//! close of the window doesn't wait for a page that can't answer (`close_requested`).
//!
//! The page is never loaded again without being asked for, so a page that crashes at every start can't loop.
//!
//! What the dead page leaves in this process needs no repair: it is what `Reload Window` (Ctrl+R) leaves too. Commands
//! under way (a write, a pack with its lock, a git or JassHelper run) end by themselves, each lock with its command;
//! the new page's file commands queue behind the old one's (`IN_ORDER`), so it reads what they wrote. The project
//! watcher, the MCP server and the fast transfer stay on, and the new page's calls find them on. Only AI clients
//! waiting for an answer of the dead page are told at once (`Mcp::page_ended`).

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

/// A crash this soon after the page was loaded again is "again": a big map's opening, where the graphics memory fills
/// up, can take more than a minute.
const SOON: Duration = Duration::from_secs(120);

const TITLE: &str = "W3Proj Studio has crashed";
const LOAD_AGAIN: &str = "Load Again";
const QUIT: &str = "Quit";

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
enum Phase {
    #[default]
    Up,
    /// Its process ended; the user is being asked.
    Ended,
    /// Loaded again after a crash, not there yet.
    Loading,
}

#[derive(Default)]
struct State {
    phase: Phase,
    /// When the page was last loaded again after a crash.
    loaded_again: Option<Instant>,
    /// The web view itself is gone (Windows: its browser process), not just the page's process: only a new start of the
    /// app brings the page back.
    view_gone: bool,
    /// Questions asked so far.
    asked: u32,
}

#[derive(Clone, PartialEq, Eq, Debug)]
struct Question {
    number: u32,
    /// Set when the page was loaded again less than `SOON` ago: how long ago.
    again_after: Option<Duration>,
}

#[derive(PartialEq, Eq, Debug)]
enum Load {
    Reload,
    Restart,
}

impl State {
    /// The page's process ended. The question to ask; None when that is being asked already.
    fn ended(&mut self, now: Instant, view_gone: bool) -> Option<Question> {
        self.view_gone |= view_gone;
        if self.phase == Phase::Ended {
            return None;
        }
        self.phase = Phase::Ended;
        self.asked += 1;
        let since = self.loaded_again.map(|t| now.saturating_duration_since(t));
        Some(Question { number: self.asked, again_after: since.filter(|d| *d < SOON) })
    }

    /// The user wants the page back: how.
    fn load_again(&mut self, now: Instant) -> Load {
        if self.view_gone {
            return Load::Restart;
        }
        self.phase = Phase::Loading;
        self.loaded_again = Some(now);
        Load::Reload
    }

    /// A page finished loading. One that ended meanwhile stays ended.
    fn loaded(&mut self) {
        if self.phase == Phase::Loading {
            self.phase = Phase::Up;
        }
    }
}

impl Question {
    fn text(&self) -> String {
        match self.again_after {
            None => "The part of W3Proj Studio that shows the window's contents has crashed. The graphics card's memory may be full: closing other programs that use it can help.\n\n\
                     Load it again to go on: the project opens again, and you are offered the unsaved changes Studio kept (it keeps them every few seconds). \
                     If you quit, they are offered the next time you open the project."
                .to_string(),
            Some(after) => format!(
                "W3Proj Studio crashed again, {} seconds after it was loaded again. Loading it once more will probably end the same way.\n\n\
                 It is better to quit, close other programs that use the graphics card, and then start Studio again. The unsaved changes Studio kept are offered the next time you open the project.",
                after.as_secs().max(1)
            ),
        }
    }
}

#[derive(Default)]
pub struct PageCrash(Mutex<State>);

impl PageCrash {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether a page is there that can answer (not crashed, not on its way back after a crash).
    pub fn up(&self) -> bool {
        self.lock().phase == Phase::Up
    }

    /// A page finished loading.
    pub fn loaded(&self) {
        self.lock().loaded();
    }
}

/// The window is asked to close. Tauri leaves that to the page once it listens for it (the page asks about unsaved
/// work, titlebar.ts), and goes on doing so after the page died: without a page the app quits here.
pub fn close_requested(app: &AppHandle) {
    if !app.state::<PageCrash>().up() {
        app.exit(0);
    }
}

/// How the question is answered.
#[derive(PartialEq, Eq, Debug)]
enum Asker {
    Dialog,
    /// A test that answers: the question is written to this folder and the answer read from it.
    Folder(PathBuf),
    /// A test run with nobody to answer: the window stays as it is, and the test's own calls fail.
    Nobody,
}

/// Test builds only (`honoured`: `cfg!(debug_assertions)`): `W3PROJ_PAGE_CRASH` (`folder`) names the folder a test answers
/// in; else with `W3PROJ_CONFIRM` (`unattended`: a hidden test app) no dialog is shown. A release build always asks.
fn asker(folder: Option<std::ffi::OsString>, unattended: bool, honoured: bool) -> Asker {
    match folder {
        Some(f) if honoured && !f.is_empty() => Asker::Folder(PathBuf::from(f)),
        _ if honoured && unattended => Asker::Nobody,
        _ => Asker::Dialog,
    }
}

/// Writes `question` to `asked-<n>.txt` and waits for `answer-<n>.txt`: true for "load".
fn ask_in_folder(folder: &Path, question: &Question) -> bool {
    let asked = folder.join(format!("asked-{}.txt", question.number));
    if let Err(e) = std::fs::write(&asked, question.text()) {
        eprintln!("{}: {e}", asked.display());
    }
    let answer = folder.join(format!("answer-{}.txt", question.number));
    loop {
        match std::fs::read_to_string(&answer).unwrap_or_default().trim() {
            "load" => return true,
            "quit" => return false,
            _ => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}

/// The page's process ended: asks what to do, on a thread of its own (the web view's signal comes on the main thread).
fn page_ended(app: &AppHandle, why: &str, view_gone: bool) {
    eprintln!("the page's process ended ({why})");
    let Some(question) = app.state::<PageCrash>().lock().ended(Instant::now(), view_gone) else { return };
    app.state::<crate::mcp::Mcp>().page_ended();
    let app = app.clone();
    // A thread, also for the dialog: the web view's signal has ended before the dialog opens or the page loads again.
    std::thread::spawn(move || {
        let unattended = std::env::var_os("W3PROJ_CONFIRM").is_some_and(|v| !v.is_empty());
        match asker(std::env::var_os("W3PROJ_PAGE_CRASH"), unattended, cfg!(debug_assertions)) {
            Asker::Nobody => {}
            Asker::Folder(folder) => answered(&app, ask_in_folder(&folder, &question)),
            Asker::Dialog => ask_in_dialog(&app, &question),
        }
    });
}

/// What the user chose: the page again, or the end of the app.
fn answered(app: &AppHandle, load: bool) {
    if !load {
        return app.exit(0);
    }
    let how = app.state::<PageCrash>().lock().load_again(Instant::now());
    let reloaded = how == Load::Reload && app.get_webview_window("main").is_some_and(|w| w.reload().is_ok());
    if !reloaded {
        app.request_restart();
    }
}

/// The question over the window. Closing it counts as Quit: nothing is lost by it, and the window behind it is empty.
/// GTK's own dialog, not the dialog plugin's: that one has no parent (it can end up behind the window) and is modal, and
/// while a modal dialog is open GTK drops a close of the window.
#[cfg(target_os = "linux")]
fn ask_in_dialog(app: &AppHandle, question: &Question) {
    use gtk::prelude::*;
    let (app2, text, again) = (app.clone(), question.text(), question.again_after.is_some());
    let shown = app.run_on_main_thread(move || {
        let parent = app2.get_webview_window("main").and_then(|w| w.gtk_window().ok());
        let dialog = gtk::MessageDialog::new(parent.as_ref(), gtk::DialogFlags::DESTROY_WITH_PARENT, gtk::MessageType::Error, gtk::ButtonsType::None, TITLE);
        dialog.set_title(TITLE);
        dialog.set_secondary_text(Some(&text));
        dialog.add_button(QUIT, gtk::ResponseType::Reject);
        dialog.add_button(LOAD_AGAIN, gtk::ResponseType::Accept);
        // Enter takes what is likely to help.
        let usual = if again { gtk::ResponseType::Reject } else { gtk::ResponseType::Accept };
        dialog.set_default_response(usual);
        if let Some(button) = dialog.widget_for_response(usual) {
            button.grab_focus();
        }
        dialog.connect_response(move |dialog, response| {
            // SAFETY: the dialog isn't used after this; GTK holds it until the signal ends.
            unsafe { dialog.destroy() };
            answered(&app2, response == gtk::ResponseType::Accept);
        });
        dialog.show_all();
    });
    if let Err(e) = shown {
        eprintln!("the question about the crashed page can't be shown: {e}");
    }
}

/// The question over the window. Closing it counts as Quit: nothing is lost by it, and the window behind it is empty.
#[cfg(not(target_os = "linux"))]
fn ask_in_dialog(app: &AppHandle, question: &Question) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let mut dialog = app
        .dialog()
        .message(question.text())
        .title(TITLE)
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCancelCustom(LOAD_AGAIN.to_string(), QUIT.to_string()));
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.parent(&window);
    }
    answered(app, dialog.blocking_show());
}

/// Listens for the end of the page's process, from before the page loads (called in setup).
pub fn watch(app: &AppHandle) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("main") else { return Ok(()) };
    let app = app.clone();
    window.with_webview(move |view| watch_view(app, view))
}

#[cfg(target_os = "linux")]
fn watch_view(app: AppHandle, view: tauri::webview::PlatformWebview) {
    use webkit2gtk::WebViewExt;
    view.inner().connect_web_process_terminated(move |_, reason| page_ended(&app, &format!("{reason:?}"), false));
}

/// WebView2 says which of its processes failed. Those it starts again by itself (graphics, audio, network) and a page that
/// is only slow to answer are no crash of the page.
#[cfg(windows)]
fn watch_view(app: AppHandle, view: tauri::webview::PlatformWebview) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED as BROWSER, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED as RENDER,
    };
    let handler = webview2_com::ProcessFailedEventHandler::create(Box::new(move |_, args| {
        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        if let Some(args) = args {
            // SAFETY: `kind` outlives the call, which writes it.
            unsafe { args.ProcessFailedKind(&mut kind)? };
            if kind == BROWSER || kind == RENDER {
                page_ended(&app, &format!("WebView2 process failure {}", kind.0), kind == BROWSER);
            }
        }
        Ok(())
    }));
    let mut token = 0;
    // SAFETY: called on the main thread, where the web view lives; `token` outlives the call.
    let added = unsafe { view.controller().CoreWebView2().and_then(|core| core.add_ProcessFailed(&handler, &mut token)) };
    if let Err(e) = added {
        eprintln!("a crash of the page won't be noticed: {e}");
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
fn watch_view(_: AppHandle, _: tauri::webview::PlatformWebview) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_crash_soon_after_loading_again_is_told_apart_from_a_first_or_a_late_one() {
        let start = Instant::now();
        let mut s = State::default();
        let first = s.ended(start, false).unwrap();
        assert_eq!(first.again_after, None, "nothing was loaded again yet");
        assert_eq!(s.load_again(start), Load::Reload);
        s.loaded();
        let again = s.ended(start + Duration::from_secs(5), false).unwrap();
        assert_eq!(again.again_after, Some(Duration::from_secs(5)));
        assert_ne!(again.number, first.number, "asked anew");
        assert!(again.text().contains("crashed again, 5 seconds") && !first.text().contains("crashed again"));
        s.load_again(start + Duration::from_secs(10));
        s.loaded();
        let late = s.ended(start + Duration::from_secs(10) + SOON, false).unwrap();
        assert_eq!(late.again_after, None, "it ran well for a while");
    }

    #[test]
    fn a_crash_while_loading_again_asks_again_and_one_being_asked_about_doesnt() {
        let now = Instant::now();
        let mut s = State::default();
        assert!(s.ended(now, false).is_some());
        assert_eq!(s.ended(now, false), None, "the question is open");
        s.load_again(now);
        assert_eq!(s.phase, Phase::Loading);
        assert!(s.ended(now, false).unwrap().again_after.is_some());
        // The load that was cut off reports its end late: the page is still dead.
        s.loaded();
        assert_eq!(s.phase, Phase::Ended);
    }

    #[test]
    fn the_page_counts_as_there_only_once_it_loaded() {
        let crash = PageCrash::default();
        assert!(crash.up(), "the first load: the window closes as ever");
        crash.lock().ended(Instant::now(), false);
        assert!(!crash.up());
        crash.lock().load_again(Instant::now());
        assert!(!crash.up(), "on its way");
        crash.loaded();
        assert!(crash.up());
    }

    #[test]
    fn a_web_view_that_is_gone_needs_a_new_start_also_when_that_shows_during_the_question() {
        let now = Instant::now();
        let mut s = State::default();
        s.ended(now, false);
        assert_eq!(s.ended(now, true), None);
        assert_eq!(s.load_again(now), Load::Restart);
    }

    #[test]
    fn only_a_test_build_answers_without_the_dialog() {
        assert_eq!(asker(Some("/t".into()), true, true), Asker::Folder("/t".into()));
        assert_eq!(asker(None, true, true), Asker::Nobody);
        assert_eq!(asker(Some("".into()), false, true), Asker::Dialog);
        assert_eq!(asker(None, false, true), Asker::Dialog);
        assert_eq!(asker(Some("/t".into()), true, false), Asker::Dialog, "a release build asks");
    }
}
