//! Game data (CASC): finding installs, listing, resolving and reading the game's files, the fast transfer.
//!
//! The game commands are `async` and do their work in `blocking`: opening the storage and decompressing a file take
//! long, and on an async worker they held the other async commands.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use backend::{err, CmdResult};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::{blocking, gamefind};

/// The opened game storage, keyed by install folder (backend::GameCache). Shared with the fast transfer's server.
#[derive(Default)]
pub(crate) struct Game(Arc<backend::GameCache>);

/// The fast game file transfer's server (backend::fastgame), while `game.fastTransfer` is on.
#[derive(Default)]
pub(crate) struct FastGame(pub(crate) Mutex<Option<backend::fastgame::Server>>);

/// Where the page fetches game files from. The token is for the page only: never print it.
#[derive(Serialize)]
pub(crate) struct FastGameEndpoint {
    port: u16,
    token: String,
}

/// The origin a page's requests carry (`tauri://localhost`, `http://tauri.localhost`, the dev server's): scheme, host
/// and port as written (the url crate calls a custom scheme's origin opaque).
fn page_origin(url: &tauri::Url) -> CmdResult<String> {
    let host = url.host_str().ok_or_else(|| format!("the page's address has no host: {}", url.scheme()))?;
    Ok(match url.port() {
        Some(p) => format!("{}://{host}:{p}", url.scheme()),
        None => format!("{}://{host}", url.scheme()),
    })
}

/// `on`: starts the fast transfer's server (once; again after a stop) and says where it is, for pages of this
/// webview's origin only. Off: stops it, closing its port. Off by default; the page asks when `game.fastTransfer` is on.
#[tauri::command]
pub(crate) fn game_fast_transfer(webview: tauri::Webview, game: State<'_, Game>, fast: State<'_, FastGame>, on: bool) -> CmdResult<Option<FastGameEndpoint>> {
    let mut slot = fast.0.lock().unwrap_or_else(|e| e.into_inner());
    if !on {
        if let Some(mut server) = slot.take() {
            server.stop();
        }
        return Ok(None);
    }
    let origin = page_origin(&webview.url().map_err(err)?)?;
    if slot.as_ref().is_some_and(|s| s.origin() != origin) {
        if let Some(mut old) = slot.take() {
            old.stop();
        }
    }
    if slot.is_none() {
        let source: Arc<dyn backend::fastgame::GameSource> = game.0.clone();
        *slot = Some(backend::fastgame::Server::start(source, &origin, Default::default()).map_err(|e| format!("fast game transfer: {e}"))?);
    }
    let server = slot.as_ref().expect("started above");
    Ok(Some(FastGameEndpoint { port: server.port(), token: server.token().to_string() }))
}

/// Files the fast transfer served since it started (0 while it's off): the app smoke's proof the page used it.
#[tauri::command]
pub(crate) fn game_fast_transfer_served(fast: State<'_, FastGame>) -> u64 {
    fast.0.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map_or(0, |s| s.served())
}

pub(crate) fn game_data(state: &Game, install: &str) -> CmdResult<Arc<casc::GameData>> {
    state.0.get(install)
}

use backend::{mode, tileset_letter, GameInfo};

/// Warcraft III installs in the usual places (Windows default folders; Steam, Lutris and Wine prefixes on
/// Linux), newest build first. Reads only each one's .build.info.
pub(crate) async fn game_find() -> CmdResult<Vec<gamefind::FoundGame>> {
    blocking(|| {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        Ok(gamefind::find(home.as_deref()))
    })
    .await
}

/// The game's `Maps` folder for the player's own maps (gamefind::user_folder), which its Custom Game lists. The
/// folder itself may not exist yet; packing into it makes it.
pub(crate) fn game_maps_folder(app: AppHandle, install: String) -> CmdResult<String> {
    let documents = app.path().document_dir().ok();
    let dir = gamefind::user_folder(Path::new(&install), documents.as_deref())?;
    Ok(dir.join("Maps").to_string_lossy().into_owned())
}

pub(crate) async fn game_info(state: State<'_, Game>, install: String) -> CmdResult<GameInfo> {
    let cache = state.0.clone();
    blocking(move || Ok(backend::game_info(&*cache.get(&install)?))).await
}

/// Newline-separated full paths of every stored file (one string keeps the
/// IPC payload small for ~90k entries).
pub(crate) async fn game_list(state: State<'_, Game>, install: String) -> CmdResult<String> {
    let cache = state.0.clone();
    blocking(move || Ok(backend::game_list(&*cache.get(&install)?))).await
}

/// Resolves a plain path (`Units\UnitData.slk`) to the stored full path.
pub(crate) async fn game_resolve(state: State<'_, Game>, install: String, path: String, mode_name: String, tileset: Option<String>) -> CmdResult<Option<String>> {
    let cache = state.0.clone();
    blocking(move || backend::game_resolve(&*cache.get(&install)?, &path, &mode_name, &tileset)).await
}

/// `game_resolve` for many paths in one call (the Problems checks look up thousands): the stored
/// full path of each, or null, in the order given.
pub(crate) async fn game_resolve_many(state: State<'_, Game>, install: String, paths: Vec<String>, mode_name: String, tileset: Option<String>) -> CmdResult<Vec<Option<String>>> {
    let cache = state.0.clone();
    blocking(move || {
        let g = cache.get(&install)?;
        let mode = mode(&mode_name)?;
        let tileset = tileset_letter(&tileset);
        Ok(paths.iter().map(|p| g.resolve(p, mode, tileset).map(str::to_string)).collect())
    })
    .await
}

/// Reads a full path (`War3.w3mod:…`) as-is, or resolves a plain path.
pub(crate) async fn game_read(state: State<'_, Game>, install: String, path: String, mode_name: String, tileset: Option<String>) -> CmdResult<tauri::ipc::Response> {
    let cache = state.0.clone();
    let bytes = blocking(move || backend::game_read(&*cache.get(&install)?, &path, &mode_name, &tileset)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

