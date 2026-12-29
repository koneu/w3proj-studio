//! The project: open, unpack a map into it, create, pack, the derived files' and map script's records, strays.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use backend::{err, normal_path, CmdResult, ProjectInfo};
use serde_json::Value;
use tauri::{AppHandle, Manager};
use w3proj::{Registry, UnpackOptions};

use crate::{game_data, strays, user_format_dirs, Game};

/// The path in one spelling (see `normal_path`): the key open tabs are remembered under. Off the
/// UI thread: an offline share can take a long time to answer.
#[tauri::command]
pub(crate) async fn path_normalize(path: String) -> String {
    let fallback = path.clone();
    tauri::async_runtime::spawn_blocking(move || normal_path(&path)).await.unwrap_or(fallback)
}

/// Off the UI thread: resolving the path (see `path_normalize`) and reading the manifest wait on
/// the disk, which on a network or mapped drive can take long.
pub(crate) async fn project_open(path: String) -> CmdResult<ProjectInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        let info = backend::open_project(&path)?;
        // A project from before the local files (derived files, their record, the script stamp, the open subterrains) were
        // in build/: moved there. What can't move stays where it was; the next open tries again.
        // A files project has no map, so none of its files are looked at or moved.
        if info.manifest["project"]["kind"] != "files" {
            let _ = w3proj::derived::move_local(Path::new(&info.root));
            // A project split before derived files and pathing overrides moved out of git: moved now. One that can't move
            // (two copies that differ, overrides that don't fit) stays, and reading those files says why.
            let _ = w3proj::terrain_layout::migrate_split(Path::new(&info.root));
        }
        Ok(info)
    })
    .await
    .map_err(err)?
}


/// Imports a map into `dir` (new project) or re-syncs an existing one. `refuse_deletes`: write nothing when
/// files under map/ or maps/ would be deleted, and fail with `WOULD_DELETE: <JSON list>` (so the app asks first).
/// `replaces`: with `refuse_deletes`, the project `dir` will take the place of (see `UnpackOptions::replaces`).
/// `overwrite_mdl_headers`: write incoming `.mdl` files verbatim even when only their export header lines changed.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn project_unpack(
    app: AppHandle,
    map: String,
    dir: String,
    allow_incomplete: bool,
    install: Option<String>,
    refuse_deletes: Option<bool>,
    replaces: Option<String>,
    overwrite_mdl_headers: Option<bool>,
    record_source: Option<bool>,
) -> CmdResult<Value> {
    let user_formats = user_format_dirs(&app)?;
    // The game's file names, for files a map has replaced (asked only when names are missing).
    let install = install.filter(|i| !i.is_empty());
    let more_names = install.clone().map(|install| {
        let app = app.clone();
        Arc::new(move || match game_data(&app.state::<Game>(), &install) {
            Ok(g) => w3proj::names::from_game_paths(g.all_paths()),
            Err(_) => Vec::new(),
        }) as w3proj::project::NameSource
    });
    // GUI triggers (war3map.wtg) become JSON when the game's TriggerData.txt can be read.
    // W3PROJ_TRIGGERDATA (debug builds only, for the app smoke test): a TriggerData.txt to use
    // instead of the game's. An unreadable file is an error, never a silent fallback.
    #[cfg(debug_assertions)]
    let trigger_data: Option<w3proj::codec::TriggerDataSource> = match std::env::var_os("W3PROJ_TRIGGERDATA").map(PathBuf::from) {
        Some(file) => {
            let bytes = std::fs::read(&file).map_err(|e| format!("W3PROJ_TRIGGERDATA {}: {e}", file.display()))?;
            let data = Arc::new(w3proj::triggerdata::TriggerData::parse(&String::from_utf8_lossy(&bytes)));
            Some(Arc::new(move || Some(data.clone())))
        }
        None => None,
    };
    #[cfg(not(debug_assertions))]
    let trigger_data: Option<w3proj::codec::TriggerDataSource> = None;
    let trigger_data = trigger_data.or_else(|| install.map(|install| {
        let app = app.clone();
        Arc::new(move || {
            let g = game_data(&app.state::<Game>(), &install).ok()?;
            let (_, bytes) = g.read(r"UI\TriggerData.txt", casc::Mode::Hd, None).ok()?;
            Some(Arc::new(w3proj::triggerdata::TriggerData::parse(&String::from_utf8_lossy(&bytes))))
        }) as w3proj::codec::TriggerDataSource
    }));
    tauri::async_runtime::spawn_blocking(move || {
        let opts = UnpackOptions {
            allow_incomplete,
            more_names,
            refuse_deletes: refuse_deletes.unwrap_or(false),
            replaces: replaces.map(PathBuf::from),
            overwrite_mdl_headers: overwrite_mdl_headers.unwrap_or(false),
            record_source: record_source.unwrap_or(false),
        };
        let mut codecs = Registry::for_project(Path::new(&dir), &user_formats).map_err(err)?;
        if let Some(source) = trigger_data {
            codecs.set_trigger_data(source);
        }
        match unpack_held(Path::new(&map), Path::new(&dir), &codecs, &opts) {
            Ok(report) => serde_json::to_value(&report).map_err(err),
            Err(w3proj::Error::Incomplete(r)) => Err(format!(
                "INCOMPLETE: {} unnamed and {} unreadable files (protected map?)",
                r.unnamed.len(),
                r.errors.len()
            )),
            Err(w3proj::Error::WouldDelete(gone)) => Err(format!("WOULD_DELETE: {}", serde_json::to_string(&gone).map_err(err)?)),
            Err(e) => Err(err(e)),
        }
    })
    .await
    .map_err(err)?
}

/// `project_unpack`'s unpacking: not while a pack reads the project (`backend::triggers::hold_writes`), and no pack or
/// save of the page meanwhile. Nothing that holds `hold_writes` calls this, and `w3proj::unpack` (the game's names and
/// TriggerData it asks for too) never takes it: the lock isn't reentrant. A checkpoint unpacked to be looked at doesn't
/// take it (`checkpoint_folder`).
fn unpack_held(map: &Path, dir: &Path, codecs: &Registry, opts: &UnpackOptions) -> w3proj::Result<w3proj::UnpackReport> {
    let _writes = (!checkpoint_folder(dir)).then(backend::triggers::hold_writes);
    w3proj::unpack(map, dir, codecs, opts)
}

/// Whether `dir` is below a project's `build/checkpoints/`, where the Checkpoints view unpacks its packed maps to compare
/// them, one after the other while the user works. No pack reads there, and holding the lock for each would keep the
/// user's saves (and the file reads queued behind them, `IN_ORDER`) waiting.
fn checkpoint_folder(dir: &Path) -> bool {
    !dir.components().any(|c| c == std::path::Component::ParentDir)
        && dir.ancestors().skip(1).any(|a| a.ends_with("build/checkpoints") && a.ancestors().nth(2).is_some_and(|project| project.join("w3proj.toml").is_file()))
}

/// Creates an empty project for a new map, or a new campaign with `campaign` (see `w3proj::create`). Runs on the
/// `IN_ORDER` thread, not the main one (`run`).
pub(crate) fn project_create(dir: String, name: String, flags: u32, max_players: u32, campaign: Option<bool>, header: Option<bool>) -> CmdResult<()> {
    // Campaigns have no map header; maps saved by World Editor 3.0.1 don't either (`header: false`).
    let with_header = !campaign.unwrap_or(false) && header.unwrap_or(true);
    let header = with_header.then_some(w3proj::header::MapHeader { name, flags, max_players, unknown: 0 });
    w3proj::project::create_as(Path::new(&dir), header, campaign.unwrap_or(false)).map_err(err)
}

/// Makes the folder `dir` a files project: a `w3proj.toml` with `[project] kind = "files"`, nothing else written.
pub(crate) fn project_create_files(dir: String) -> CmdResult<()> {
    w3proj::project::create_files(Path::new(&dir)).map_err(err)
}

/// Packs the project (`w3proj::pack`). `attributes`: the map (and its chapter maps) gets an (attributes) as
/// `w3proj pack --attributes` writes it (setting pack.attributes); left out, the output is as without it.
/// `list_locale_tables`: the packed import lists name the languages' string tables they don't, as
/// `w3proj pack --list-locale-tables` (setting pack.listLocaleTables; w3proj.toml's `[pack] list_locale_tables` too).
/// `script`: the map's script replaced in the packed map only (`w3proj::project::pack_with_script`; Test Map's
/// recorder, app/src/lib/script/recorder.ts); it needs an `output` other than the project's release output, so a
/// replaced script can't take the place of a normal pack.
pub(crate) async fn project_pack(app: AppHandle, root: String, output: Option<String>, attributes: Option<bool>, list_locale_tables: Option<bool>, script: Option<PackScript>) -> CmdResult<Value> {
    let user_formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let codecs = Registry::for_project(Path::new(&root), &user_formats).map_err(err)?;
        let script = script.map(|s| w3proj::project::ScriptReplace { name: s.name, token: s.token, text: s.text.into_bytes() });
        let r = pack_project(Path::new(&root), output.as_deref().map(Path::new), &codecs, attributes, list_locale_tables, script.as_ref())?;
        serde_json::to_value(&r).map_err(err)
    })
    .await
    .map_err(err)?
}

/// A replaced script for `project_pack`, as the page sends it: `token` is `project_script`'s for the script `text`
/// was made from.
#[derive(serde::Deserialize)]
pub struct PackScript {
    name: String,
    token: String,
    text: String,
}

/// The map's own script as a pack puts it in (`w3proj::project::packed_script`): `{ name, text, token }`, or null when
/// it has none. A script that isn't UTF-8 is refused: the page's text of it wouldn't give its bytes back.
pub(crate) async fn project_script(root: String) -> CmdResult<Value> {
    crate::blocking(move || {
        let Some((name, bytes)) = w3proj::project::packed_script(Path::new(&root)).map_err(err)? else { return Ok(Value::Null) };
        let token = w3proj::project::script_token(&bytes);
        let text = String::from_utf8(bytes).map_err(|_| format!("{name} isn't UTF-8 text"))?;
        Ok(serde_json::json!({ "name": name, "text": text, "token": token }))
    })
    .await
}

/// What `project_pack` would write, file by file (`backend::pack_sizes`; the Size Report). Packs in memory and writes
/// nothing. A trigger save running meanwhile waits as for a pack.
pub(crate) async fn pack_sizes(app: AppHandle, root: String, attributes: Option<bool>, list_locale_tables: Option<bool>) -> CmdResult<Value> {
    let user_formats = user_format_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _writes = backend::triggers::hold_writes();
        let r = backend::pack_sizes(&root, &user_formats, attributes.unwrap_or(false), list_locale_tables.unwrap_or(false))?;
        serde_json::to_value(&r).map_err(err)
    })
    .await
    .map_err(err)?
}

/// `project_pack`'s packing: the project's files as they are (the app pruned its strings first), through the CLI's own
/// `w3proj::pack_with`, so `attributes` gives the (attributes) of `w3proj pack --attributes` (and `list_locale_tables`
/// the import lists of `--list-locale-tables`).
/// A trigger save running meanwhile waits until the pack has read the files (`backend::triggers::hold_writes`): the
/// pack never takes the trigger tree half saved, whatever the page waited for.
fn pack_project(root: &Path, output: Option<&Path>, codecs: &Registry, attributes: Option<bool>, list_locale_tables: Option<bool>, script: Option<&w3proj::project::ScriptReplace>) -> CmdResult<w3proj::PackReport> {
    let options = w3proj::PackOptions { attributes: attributes.unwrap_or(false), list_locale_tables: list_locale_tables.unwrap_or(false), ..Default::default() };
    let _writes = backend::triggers::hold_writes();
    #[cfg(test)]
    PACK_HOOK.with(|h| if let Some(h) = h.get() { h() });
    let Some(script) = script else { return w3proj::pack_with(root, output, codecs, options).map_err(err) };
    let output = output.ok_or("a replaced script needs an output of its own")?;
    let release = w3proj::project::default_output(root, &w3proj::project::Manifest::load_map(root, "pack").map_err(err)?).map_err(err)?;
    if paths_same(output, &release) {
        return Err(format!("{} is the project's release output: a replaced script never goes there", output.display()));
    }
    w3proj::project::pack_with_script(root, output, codecs, options, script).map_err(err)
}

/// Whether two paths name one file: compared as given and, where both exist up to their folder, by the folder's
/// canonical form.
fn paths_same(a: &Path, b: &Path) -> bool {
    let canon = |p: &Path| match (p.parent().and_then(|d| std::fs::canonicalize(d).ok()), p.file_name()) {
        (Some(d), Some(n)) => d.join(n),
        _ => p.to_path_buf(),
    };
    a == b || canon(a) == canon(b)
}

#[cfg(test)]
thread_local! {
    /// Called inside `pack_project` before it packs (tests: what holds while the pack runs).
    static PACK_HOOK: std::cell::Cell<Option<fn()>> = const { std::cell::Cell::new(None) };
}

/// The project's terrain and doodad files as they are now (`w3proj::derived`), taken before pathing, shadows and the
/// minimap are made from them. With subterrains closed, those of the open ones and how many are closed
/// (`sources_open`): the record then says the files follow part of the map only.
pub(crate) async fn derived_sources(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let s = w3proj::derived::sources_open(Path::new(&root)).map_err(err)?;
        serde_json::to_value(&s).map_err(err)
    })
    .await
    .map_err(err)?
}

/// Records that pathing, shadows and the minimap were made from `sources` (`derived_sources`): a pack outside the app
/// (`w3proj pack`) refuses them once the terrain or doodads change again.
pub(crate) async fn derived_record(root: String, sources: std::collections::BTreeMap<String, String>) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || w3proj::derived::record(Path::new(&root), &sources).map_err(err))
        .await
        .map_err(err)?
}

/// The project's map script mode and, for a generated script, whether it follows its sources (`backend::script::state`).
pub(crate) async fn script_state(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::script::state(&root)?).map_err(err))
        .await
        .map_err(err)?
}

/// The files the map script is made from as they are now, taken before the generator runs (`backend::script::sources`).
pub(crate) async fn script_sources(root: String) -> CmdResult<Value> {
    tauri::async_runtime::spawn_blocking(move || serde_json::to_value(backend::script::sources(&root)?).map_err(err))
        .await
        .map_err(err)?
}

/// Records that the generated map script was made from `sources` (`script_sources`): `w3proj pack` takes it while they
/// stay so (`backend::script::record`).
pub(crate) async fn script_record(root: String, sources: std::collections::BTreeMap<String, String>) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || backend::script::record(&root, &sources))
        .await
        .map_err(err)?
}

/// Switches the map script between a tracked file and a generated one in `build/derived/` (`backend::script::set_mode`).
pub(crate) async fn script_set_mode(root: String, mode: String) -> CmdResult<Value> {
    // Rewrites trigger and script files together: not while a trigger save or a pack runs.
    tauri::async_runtime::spawn_blocking(move || {
        let _writes = backend::triggers::hold_writes();
        serde_json::to_value(backend::script::set_mode(&root, &mode)?).map_err(err)
    })
        .await
        .map_err(err)?
}

/// Stray files of the project at `root` (see `strays`): found, never changed.
pub(crate) async fn project_strays(root: String) -> CmdResult<Vec<strays::Stray>> {
    tauri::async_runtime::spawn_blocking(move || strays::scan(Path::new(&root))).await.map_err(err)
}

/// Moves one stray file of the project where it belongs, or deletes it when it is a copy of the file there.
pub(crate) async fn project_fix_stray(root: String, path: String) -> CmdResult<strays::Fixed> {
    tauri::async_runtime::spawn_blocking(move || {
        // Not while a pack reads the project (as fs_rename and fs_delete).
        let _writes = backend::triggers::hold_writes();
        strays::fix(Path::new(&root), Path::new(&path))
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod pack_tests {
    use super::*;

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map")
    }
    /// The built-in codecs with the fixture's made-up TriggerData, as the CLI's tests pack the mini map.
    fn registry() -> Registry {
        let text = std::fs::read_to_string(fixture().join("../TriggerData.txt")).unwrap();
        let data = std::sync::Arc::new(w3proj::triggerdata::TriggerData::parse(&text));
        let mut codecs = Registry::default();
        codecs.set_trigger_data(std::sync::Arc::new(move || Some(data.clone())));
        codecs
    }
    /// The mini map packed by `pack` into a file of its own; its bytes.
    fn packed<E: std::fmt::Debug>(name: &str, pack: impl FnOnce(&Path) -> Result<w3proj::PackReport, E>) -> Vec<u8> {
        let dir = std::env::temp_dir().join(format!("w3proj-pack-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join(name);
        pack(&out).unwrap();
        let bytes = std::fs::read(&out).unwrap();
        let _ = std::fs::remove_file(&out);
        bytes
    }

    /// Whether a trigger save could start within `wait` (`hold_writes` taken on another thread).
    fn a_save_could_start_within(wait: std::time::Duration) -> bool {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _held = backend::triggers::hold_writes();
            let _ = tx.send(());
        });
        rx.recv_timeout(wait).is_ok()
    }

    /// Moving or deleting a stray file waits while a pack reads the project, whatever it then answers (here a refusal:
    /// no such project); looking for them doesn't (control).
    #[test]
    fn fixing_a_stray_waits_while_a_pack_reads_the_project() {
        use crate::commands::{runs_while_a_pack_reads, waits_while_a_pack_reads};
        use tauri::async_runtime::block_on;
        let root = std::env::temp_dir().join("w3proj-stray-lock-test-none").to_string_lossy().into_owned();
        let (r, p) = (root.clone(), format!("{root}/a.txt"));
        assert!(waits_while_a_pack_reads(move || drop(block_on(project_fix_stray(r, p)))), "project_fix_stray");
        assert!(runs_while_a_pack_reads(move || drop(block_on(project_strays(root)))), "project_strays only reads");
    }

    /// Unpacking into a project waits while a pack reads it, then writes it. A checkpoint unpacked below build/checkpoints/
    /// doesn't wait; a folder of that name that isn't a project's does.
    #[test]
    fn an_unpack_waits_while_a_pack_reads_the_project() {
        use crate::commands::{runs_while_a_pack_reads, waits_while_a_pack_reads};
        let dir = std::env::temp_dir().join(format!("w3proj-unpack-lock-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let map = dir.join("mini.w3x");
        w3proj::pack(&fixture(), Some(&map), &registry()).unwrap();
        let unpack = |to: &Path| {
            let (map, to) = (map.clone(), to.to_path_buf());
            move || drop(unpack_held(&map, &to, &registry(), &UnpackOptions::default()).unwrap())
        };
        let waits = |to: &Path| waits_while_a_pack_reads(unpack(to));
        let project = dir.join("project");
        assert!(waits(&project), "project_unpack");
        assert!(project.join("w3proj.toml").is_file() && project.join("map/war3map.w3i.json").is_file());
        let checkpoint = project.join("build/checkpoints/.scratch");
        // The unpack itself may take longer than what counts as waiting: it has to end while the writes are held.
        assert!(runs_while_a_pack_reads(unpack(&checkpoint)), "a checkpoint looked at");
        assert!(checkpoint.join("map/war3map.w3i.json").is_file());
        assert!(!checkpoint_folder(&project.join("build/checkpoints/../../map")) && !checkpoint_folder(&project.join("build/checkpoints")));
        assert!(waits(&dir.join("build/checkpoints/x")), "not a project's checkpoints");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    static SAVE_STARTED_DURING_PACK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

    /// A trigger save waits while the app packs (the pack holds `backend::triggers::hold_writes`), so the pack never
    /// reads the trigger tree half saved; once the pack is done, a save starts (control).
    #[test]
    fn a_trigger_save_waits_while_the_project_packs() {
        let (root, codecs) = (fixture(), registry());
        fn during() {
            SAVE_STARTED_DURING_PACK.store(a_save_could_start_within(std::time::Duration::from_millis(300)), std::sync::atomic::Ordering::SeqCst);
        }
        PACK_HOOK.with(|h| h.set(Some(during)));
        let _ = packed("held.w3x", |o| pack_project(&root, Some(o), &codecs, None, None, None));
        PACK_HOOK.with(|h| h.set(None));
        assert!(!SAVE_STARTED_DURING_PACK.load(std::sync::atomic::Ordering::SeqCst), "a trigger save started while the pack ran");
        assert!(a_save_could_start_within(std::time::Duration::from_secs(60)), "a save starts after the pack");
    }

    #[test]
    fn without_the_setting_the_app_packs_as_before_and_with_it_writes_the_clis_attributes() {
        let (root, codecs) = (fixture(), registry());
        let before = packed("before.w3x", |o| w3proj::pack(&root, Some(o), &codecs));
        let unset = packed("unset.w3x", |o| pack_project(&root, Some(o), &codecs, None, None, None));
        let off = packed("off.w3x", |o| pack_project(&root, Some(o), &codecs, Some(false), Some(false), None));
        assert!(unset == before, "with no attributes asked for, the app's pack isn't byte for byte what it was");
        assert!(off == before, "with attributes off, the app's pack isn't byte for byte what it was");
        let none = mpq::Archive::from_bytes(before.clone()).unwrap();
        assert!(none.read(mpq::attributes::NAME).is_err(), "a default pack has an (attributes)");

        // `w3proj pack --attributes --keep-unused-strings` (main.rs: PackOptions { prune: false, attributes, list_locale_tables }).
        let cli_options = w3proj::PackOptions { prune: false, attributes: true, list_locale_tables: false };
        let cli = packed("cli.w3x", |o| w3proj::pack_with(&root, Some(o), &codecs, cli_options));
        let on = packed("on.w3x", |o| pack_project(&root, Some(o), &codecs, Some(true), None, None));
        assert!(on != before, "control: the pack with (attributes) is another archive");
        assert!(on == cli, "the app's pack with (attributes) isn't the CLI's");
        let archive = mpq::Archive::from_bytes(on).unwrap();
        let raw = archive.read(mpq::attributes::NAME).expect("the app's pack with the setting has an (attributes)");
        let blocks = archive.header().block_table_entries as usize;
        assert!(mpq::attributes::Attributes::parse(&raw, blocks).is_ok(), "its (attributes) reads");
    }

    /// Test Map's replaced script (its recorder) goes into the test copy only: the project's release output is refused
    /// before anything is written, and without a replacement the app packs as before.
    #[test]
    fn a_replaced_script_goes_into_a_test_copy_and_never_the_release_output() {
        let (root, codecs) = (fixture(), registry());
        let v = tauri::async_runtime::block_on(project_script(root.to_string_lossy().into_owned())).unwrap();
        assert_eq!(v["name"], "war3map.j");
        let original = v["text"].as_str().unwrap().to_string();
        let script = w3proj::project::ScriptReplace { name: "war3map.j".into(), token: v["token"].as_str().unwrap().into(), text: format!("{original}// w3ps_rec_ test\n").into_bytes() };
        let test = packed("test.w3x", |o| pack_project(&root, Some(o), &codecs, None, None, Some(&script)));
        let read = |bytes: Vec<u8>| String::from_utf8(mpq::Archive::from_bytes(bytes).unwrap().read("war3map.j").unwrap()).unwrap();
        assert!(read(test).ends_with("// w3ps_rec_ test\n"), "the test copy has the replacement");
        let normal = packed("normal.w3x", |o| pack_project(&root, Some(o), &codecs, None, None, None));
        assert_eq!(read(normal), original, "a pack without it has the project's script");
        let release = w3proj::project::default_output(&root, &w3proj::project::Manifest::load_map(&root, "pack").unwrap()).unwrap();
        let existed = release.exists();
        let e = pack_project(&root, Some(&release), &codecs, None, None, Some(&script)).unwrap_err();
        assert!(e.contains("release output"), "{e}");
        assert_eq!(release.exists(), existed, "nothing was written to the release output");
        assert!(pack_project(&root, None, &codecs, None, None, Some(&script)).unwrap_err().contains("output of its own"));
    }
}
