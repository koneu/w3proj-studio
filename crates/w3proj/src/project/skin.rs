//! Whether empty version-8 placement files carry `skinId`, from `war3map.w3i`.

use super::*;

/// First World Editor version whose version-8 placement files (`war3map.doo`, `war3mapUnits.doo`)
/// carry `skinId` (Reforged 1.32; measured in World Editor: 6088 crashes with `skinId`, 6089 opens).
pub const REFORGED_SKIN_ID_EDITOR_VERSION: u32 = 6089;

/// What `war3map.w3i` says about whether empty version-8 `.doo` files carry `skinId`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum W3iSkinStatus {
    Known(bool),
    Absent,
    Unreadable,
}

pub(super) fn w3i_skin_status_from_json(bytes: &[u8]) -> W3iSkinStatus {
    let Ok(doc) = serde_json::from_slice::<serde_json::Value>(bytes) else {
        return W3iSkinStatus::Unreadable;
    };
    let Some(ed) = doc
        .get("editorVersion")
        .and_then(serde_json::Value::as_u64)
        .filter(|&v| v <= u32::MAX as u64)
    else {
        return W3iSkinStatus::Unreadable;
    };
    W3iSkinStatus::Known(ed >= REFORGED_SKIN_ID_EDITOR_VERSION as u64)
}

pub(super) fn w3i_skin_status_from_raw(bytes: &[u8], codecs: &Registry) -> W3iSkinStatus {
    for codec in codecs.for_archive_name("war3map.w3i") {
        if let Ok(json) = codec.decode("war3map.w3i", bytes) {
            return w3i_skin_status_from_json(&json);
        }
    }
    W3iSkinStatus::Unreadable
}

pub(super) fn w3i_skin_status_in_map(files: &BTreeMap<String, Vec<u8>>, errors: &[(String, String)], codecs: &Registry) -> W3iSkinStatus {
    if let Some((_, bytes)) = files.iter().find(|(k, _)| k.eq_ignore_ascii_case("war3map.w3i.json")) {
        return w3i_skin_status_from_json(bytes);
    }
    if let Some((_, bytes)) = files.iter().find(|(k, _)| k.eq_ignore_ascii_case("war3map.w3i")) {
        return w3i_skin_status_from_raw(bytes, codecs);
    }
    if errors.iter().any(|(name, _)| name.eq_ignore_ascii_case("war3map.w3i")) {
        return W3iSkinStatus::Unreadable;
    }
    W3iSkinStatus::Absent
}

/// Checks `map_dir` for `war3map.w3i.json` or raw `war3map.w3i` (case-insensitively) and returns
/// whether its `editorVersion` indicates Reforged `skinId` layout.
pub fn w3i_skin_status_in_dir(map_dir: &Path, codecs: &Registry) -> W3iSkinStatus {
    let Ok(entries) = fs::read_dir(map_dir) else {
        return W3iSkinStatus::Unreadable;
    };
    let mut json_path = None;
    let mut raw_path = None;
    for entry in entries {
        let Ok(entry) = entry else {
            return W3iSkinStatus::Unreadable;
        };
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.eq_ignore_ascii_case("war3map.w3i.json") {
            json_path = Some(entry.path());
            break;
        } else if name.eq_ignore_ascii_case("war3map.w3i") {
            raw_path = Some(entry.path());
        }
    }
    if let Some(p) = json_path {
        return fs::read(&p).map_or(W3iSkinStatus::Unreadable, |b| w3i_skin_status_from_json(&b));
    }
    if let Some(p) = raw_path {
        return fs::read(&p).map_or(W3iSkinStatus::Unreadable, |b| w3i_skin_status_from_raw(&b, codecs));
    }
    W3iSkinStatus::Absent
}

pub(super) fn placed_list_key(archive_name: &str) -> Option<&'static str> {
    if archive_name.eq_ignore_ascii_case("war3map.doo") {
        Some("doodads")
    } else if archive_name.eq_ignore_ascii_case("war3mapUnits.doo") {
        Some("units")
    } else {
        None
    }
}

/// Resolves `skinIds` on decoded empty version-8 `war3map.doo` / `war3mapUnits.doo` JSON from
/// `war3map.w3i` status, returning a diagnostic note if the file is an empty version-8 placement file.
/// When `war3map.w3i` is `Unreadable`, `preserve_on_unreadable` (if `Some`) keeps the caller's
/// existing flag instead of defaulting to `false`.
pub fn resolve_empty_v8_skin_ids(
    archive_name: &str,
    json_bytes: &mut Vec<u8>,
    status: impl FnOnce() -> W3iSkinStatus,
    codecs: &Registry,
    preserve_on_unreadable: Option<bool>,
) -> Option<String> {
    let list_key = placed_list_key(archive_name)?;
    let mut doc: serde_json::Value = serde_json::from_slice(json_bytes).ok()?;
    if doc.get("version").and_then(serde_json::Value::as_u64) != Some(8) {
        return None;
    }
    if !doc
        .get(list_key)
        .and_then(serde_json::Value::as_array)
        .is_some_and(Vec::is_empty)
    {
        return None;
    }
    let w3i = status();
    let target = match w3i {
        W3iSkinStatus::Known(v) => v,
        W3iSkinStatus::Absent => false,
        W3iSkinStatus::Unreadable => preserve_on_unreadable.unwrap_or(false),
    };
    let note = match w3i {
        W3iSkinStatus::Known(v) => format!("skinIds={v} from war3map.w3i (empty v8 list fits both)"),
        W3iSkinStatus::Absent => "skinIds=false (war3map.w3i absent; empty v8 list fits both)".into(),
        W3iSkinStatus::Unreadable => format!("skinIds={target} (war3map.w3i unreadable; empty v8 list fits both)"),
    };
    if doc.get("skinIds").and_then(serde_json::Value::as_bool) != Some(target) {
        if let Some(obj) = doc.as_object_mut() {
            obj.insert("skinIds".into(), serde_json::Value::Bool(target));
        }
        if let Ok(mut out) = serde_json::to_vec_pretty(&doc) {
            out.push(b'\n');
            let verified = codecs.for_archive_name(archive_name).any(|c| {
                matches!(
                    (c.encode(archive_name, json_bytes), c.encode(archive_name, &out)),
                    (Ok(a), Ok(b)) if a == b
                )
            });
            if verified {
                *json_bytes = out;
            }
        }
    }
    Some(note)
}
