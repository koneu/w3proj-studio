import test from "node:test";
import assert from "node:assert/strict";
import {
  categorizeCommit,
  formatReleaseNotes,
  isInternalFile,
  isNoiseCommit,
  pickPreviousTag,
} from "../../scripts/release-notes.mjs";

test("pickPreviousTag skips current tag and returns latest earlier tag or null", () => {
  assert.equal(pickPreviousTag(["v0.5.1", "v0.5.0", "v0.4.0"], "v0.5.1"), "v0.5.0");
  assert.equal(pickPreviousTag(["v0.4.0", "v0.3.0"], "v0.5.1"), "v0.4.0");
  assert.equal(pickPreviousTag(["v0.1.0"], "v0.1.0"), null);
  assert.equal(pickPreviousTag([], "v0.1.0"), null);
});

test("isInternalFile and isNoiseCommit filter dependabot, version bumps, refactors, and test/doc-only commits", () => {
  assert.equal(isInternalFile("docs/testing/pictures.md"), true);
  assert.equal(isInternalFile("app/scripts/app-smoke.mjs"), true);
  assert.equal(isInternalFile("app/src/lib/model/renderer.test.ts"), true);
  assert.equal(isInternalFile("app/src/lib/model/renderer.ts"), false);

  assert.equal(isNoiseCommit({ author: "dependabot[bot]", subject: "Bump toml from 0.9 to 1.0", files: ["Cargo.lock"] }), true);
  assert.equal(isNoiseCommit({ author: "koneu", subject: "build(deps): bump actions", files: [".github/workflows/ci.yml"] }), true);
  assert.equal(isNoiseCommit({ author: "koneu", subject: "Version 0.5.1", files: ["app/package.json"] }), true);
  assert.equal(isNoiseCommit({ author: "koneu", subject: "src-tauri: move commands (pure move)", files: ["app/src-tauri/src/lib.rs"] }), true);
  assert.equal(isNoiseCommit({ author: "koneu", subject: "sound editor: helper split (no change)", files: ["app/src/builtin/sound-editor/index.ts"] }), true);
  assert.equal(isNoiseCommit({ author: "koneu", subject: "docs: update guide", files: ["docs/README.md", "tests/foo.mjs"] }), true);
  assert.equal(isNoiseCommit({ author: "koneu", subject: "app-smoke: add smoke check", files: ["app/src/builtin/foo/index.ts"] }), true);

  assert.equal(isNoiseCommit({ author: "koneu", subject: "Terrain view: fix HD water reflection", files: ["app/src/builtin/terrain-viewer/renderer.ts"] }), false);
});

test("categorizeCommit assigns commits to expected sections", () => {
  assert.equal(categorizeCommit({ subject: "Fix water", files: ["app/src/builtin/terrain-viewer/renderer.ts"] }), "Terrain Viewer & Rendering");
  assert.equal(categorizeCommit({ subject: "Fix row cache", files: ["app/src/builtin/import-manager/index.ts"] }), "Editors");
  assert.equal(categorizeCommit({ subject: "MCP: scatter_objects", files: ["app/src/builtin/mcp-server/index.ts"] }), "CLI, Formats & MCP");
  assert.equal(categorizeCommit({ subject: "Source Control: history race", files: ["app/src/builtin/source-control/index.ts"] }), "Workbench & App");
  assert.equal(categorizeCommit({ subject: "Misc helper", files: ["app/src/shared/misc.ts"] }), "Other Changes");
});

test("formatReleaseNotes groups sections, deduplicates, collapses large lists, and adds compare URL", () => {
  const baseCommits = [
    { hash: "1111111", author: "dependabot[bot]", subject: "Bump notify", files: ["Cargo.toml"] },
    { hash: "2222222", author: "koneu", subject: "Version 0.5.1", files: ["app/package.json"] },
    { hash: "3333333", author: "koneu", subject: "Add soft particles", files: ["app/src/lib/model/particles.ts"] },
    { hash: "4444444", author: "koneu", subject: "Add soft particles", files: ["app/src/lib/model/particles.ts"] },
    { hash: "5555555", author: "koneu", subject: "Trigger editor speed-up", files: ["app/src/builtin/trigger-editor/index.ts"] },
  ];

  const small = formatReleaseNotes({ commits: baseCommits, tag: "v0.5.1", prevTag: "v0.4.0", repo: "koneu/w3proj-studio" });
  assert.match(small, /### Terrain Viewer & Rendering\n\n- Add soft particles \(`3333333`\)/);
  assert.doesNotMatch(small, /4444444/);
  assert.match(small, /### Editors\n\n- Trigger editor speed-up \(`5555555`\)/);
  assert.doesNotMatch(small, /Dependabot|Bump notify|Version 0\.5\.1|CLI, Formats & MCP/);
  assert.match(small, /\*\*Full Changelog\*\*: https:\/\/github\.com\/koneu\/w3proj-studio\/compare\/v0\.4\.0\.\.\.v0\.5\.1/);

  const initial = formatReleaseNotes({ commits: [], tag: "v0.1.0", prevTag: null, repo: "koneu/w3proj-studio" });
  assert.match(initial, /No user-facing changes since the initial commit\./);
  assert.match(initial, /\*\*Full Changelog\*\*: https:\/\/github\.com\/koneu\/w3proj-studio\/commits\/v0\.1\.0/);

  const many = Array.from({ length: 65 }, (_, i) => ({
    hash: String(i).padStart(7, "0"),
    author: "koneu",
    subject: `Terrain change ${i}`,
    files: ["app/src/builtin/terrain-viewer/renderer.ts"],
  }));
  const large = formatReleaseNotes({ commits: many, tag: "v0.5.1", prevTag: "v0.4.0", repo: "koneu/w3proj-studio", collapseThreshold: 15 });
  assert.match(large, /<details>\n<summary>Terrain Viewer & Rendering \(65 changes\)<\/summary>/);
  assert.match(large, /<\/details>/);
});
