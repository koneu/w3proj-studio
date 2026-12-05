//! A files project (`[project] kind = "files"`): a folder opened to look at its files, with no map. Its manifest
//! round-trips, a map project's manifest is untouched by the new key, and what needs a map refuses with one sentence.

use std::path::{Path, PathBuf};

use w3proj::project::{self, Manifest, ProjectKind};

/// A folder under the build's scratch folder, removed when it goes out of scope.
struct TestDir(PathBuf);
impl TestDir {
    fn new(name: &str) -> TestDir {
        let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("w3proj-files-{name}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        TestDir(dir)
    }
}
impl Drop for TestDir {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).ok();
    }
}

#[test]
fn create_files_writes_only_the_manifest_with_the_kind() {
    let dir = TestDir::new("create");
    std::fs::write(dir.0.join("a.mdx"), b"x").unwrap();
    project::create_files(&dir.0).unwrap();
    let text = std::fs::read_to_string(dir.0.join(project::MANIFEST)).unwrap();
    assert!(text.contains("[project]") && text.contains("kind = \"files\""), "{text}");
    let names: Vec<_> = std::fs::read_dir(&dir.0).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names.len(), 2, "only the manifest was added: {names:?}");
    let m = Manifest::load(&dir.0).unwrap();
    assert_eq!(m.project.kind, ProjectKind::Files);
    assert!(m.is_files() && m.map.is_none());
    // Saving it again changes nothing, byte for byte.
    m.save(&dir.0).unwrap();
    assert_eq!(std::fs::read_to_string(dir.0.join(project::MANIFEST)).unwrap(), text);
}

#[test]
fn a_folder_with_a_manifest_is_not_made_a_files_project() {
    let dir = TestDir::new("again");
    std::fs::write(dir.0.join(project::MANIFEST), "format = 1\n").unwrap();
    assert!(project::create_files(&dir.0).is_err());
    assert_eq!(std::fs::read_to_string(dir.0.join(project::MANIFEST)).unwrap(), "format = 1\n", "nothing was written");
    assert!(project::create_files(&dir.0.join("missing")).is_err(), "control: a folder that isn't there");
}

#[test]
fn a_map_manifest_reads_and_saves_unchanged_without_the_key() {
    let dir = TestDir::new("map");
    let text = "# mine\nformat = 1 # the format\n\n[archive]\nsector_size_shift = 3\n\n[pack]\noutput = 'out.w3x'\n";
    std::fs::write(dir.0.join(project::MANIFEST), text).unwrap();
    let m = Manifest::load(&dir.0).unwrap();
    assert_eq!(m.project.kind, ProjectKind::Map);
    m.save(&dir.0).unwrap();
    assert_eq!(std::fs::read_to_string(dir.0.join(project::MANIFEST)).unwrap(), text);
    // A fresh map manifest doesn't write the section either.
    let fresh = TestDir::new("fresh");
    project::create(&fresh.0, None).unwrap();
    assert!(!std::fs::read_to_string(fresh.0.join(project::MANIFEST)).unwrap().contains("[project]"));
}

#[test]
fn other_keys_of_a_project_section_stay_and_kind_files_stays() {
    let dir = TestDir::new("keys");
    let text = "format = 1\n\n[project]\nkind = \"files\"\nnote = \"mine\"\n\n[archive]\nsector_size_shift = 3\n\n[pack]\n";
    std::fs::write(dir.0.join(project::MANIFEST), text).unwrap();
    let m = Manifest::load(&dir.0).unwrap();
    assert!(m.is_files());
    m.save(&dir.0).unwrap();
    assert_eq!(std::fs::read_to_string(dir.0.join(project::MANIFEST)).unwrap(), text);
}

#[test]
fn pack_and_sync_refuse_a_files_project_with_one_sentence() {
    let dir = TestDir::new("refuse");
    project::create_files(&dir.0).unwrap();
    let before = std::fs::read(dir.0.join(project::MANIFEST)).unwrap();
    let codecs = w3proj::Registry::default();
    let err = project::pack_with(&dir.0, None, &codecs, project::PackOptions::default()).unwrap_err().to_string();
    assert!(err.contains("is a files project (w3proj.toml [project] kind = \"files\"): it has no map to pack"), "{err}");
    assert!(err.contains(&dir.0.display().to_string()), "{err}");
    let err = project::read_project(&dir.0).unwrap_err().to_string();
    assert!(err.contains("it has no map to pack"), "{err}");
    assert_eq!(std::fs::read(dir.0.join(project::MANIFEST)).unwrap(), before);
    assert!(!dir.0.join("build").exists(), "nothing was made");
}
