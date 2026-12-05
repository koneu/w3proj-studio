//! `w3proj pack`, `check` and `rebuild` on a files project (`[project] kind = "files"`): one sentence, no map made.
mod common;

use std::path::Path;

#[test]
fn pack_check_and_rebuild_refuse_a_files_project_in_one_sentence() {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("w3proj-cli-files-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let manifest = "format = 1\n\n[project]\nkind = \"files\"\n";
    std::fs::write(dir.join("w3proj.toml"), manifest).unwrap();
    std::fs::write(dir.join("a.mdx"), b"x").unwrap();
    for (cmd, what) in [("pack", "pack"), ("check", "check"), ("rebuild", "rebuild")] {
        let out = common::w3proj_cmd().arg(cmd).arg(&dir).output().unwrap();
        let err = String::from_utf8_lossy(&out.stderr);
        assert!(!out.status.success(), "{cmd}: {err}");
        let want = format!("is a files project (w3proj.toml [project] kind = \"files\"): it has no map to {what}");
        assert!(err.contains(&want), "{cmd}: {err}");
        assert_eq!(err.matches("error").count(), 1, "{cmd}: one error, not a chain from the depths: {err}");
    }
    let mut names: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    assert_eq!(names, ["a.mdx", "w3proj.toml"], "nothing was made");
    assert_eq!(std::fs::read_to_string(dir.join("w3proj.toml")).unwrap(), manifest);
    // Control: the same commands on a folder that is no files project don't say so.
    std::fs::write(dir.join("w3proj.toml"), "format = 1\n").unwrap();
    let out = common::w3proj_cmd().arg("pack").arg(&dir).output().unwrap();
    assert!(!String::from_utf8_lossy(&out.stderr).contains("files project"));
    let _ = std::fs::remove_dir_all(&dir);
}
