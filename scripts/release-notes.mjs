// Generates Markdown release notes from git commits between the previous reachable version tag and a target commit.
// Used by `.github/workflows/release.yml` instead of GitHub's `--generate-notes` (which only lists merged PRs).
//
//   node scripts/release-notes.mjs --tag v0.5.1 --to HEAD --repo koneu/w3proj-studio --out notes.md

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename } from "node:path";

const SECTIONS = [
  "Terrain Viewer & Rendering",
  "Editors",
  "CLI, Formats & MCP",
  "Workbench & App",
  "Other Changes",
];

const MAX_BODY_CHARS = 120_000;

/** Whether a repo-relative path is documentation, tests, or developer tooling rather than shipped product code. */
export function isInternalFile(filePath) {
  const p = String(filePath).replaceAll("\\", "/").replace(/^\.\//, "");
  return (
    p.startsWith("docs/") ||
    p.startsWith("tests/") ||
    p.startsWith("app/scripts/") ||
    p.startsWith(".github/") ||
    p.startsWith("scripts/") ||
    /\.test\.(m?[jt]s)$/i.test(p) ||
    /\.md$/i.test(p) ||
    p === "app/tsconfig.test.json"
  );
}

/** Whether a commit is dependency/version/internal-tooling noise that shouldn't clutter release notes. */
export function isNoiseCommit({ author = "", subject = "", files = [] }) {
  const s = String(subject).trim();
  if (!s) return true;
  if (/dependabot/i.test(String(author)) || /^(build\(deps\)|bump\s)/i.test(s)) return true;
  if (/^(version|release)\s+v?\d+\.\d+/i.test(s)) return true;
  if (/\((no change|pure move)\)/i.test(s)) return true;
  if (files.length > 0 && files.every(isInternalFile)) return true;
  if (/^(tests?|docs?(\/[^:]*)?|app-smoke|app-drive|we-compare|we-drive|we-specs|batch gate|hostile corpus|schemas test|animvariety test)\b/i.test(s)) {
    return true;
  }
  return false;
}

/** Classifies a commit into one of the user-facing release note sections. */
export function categorizeCommit({ subject = "", files = [] }) {
  const norm = files.map((f) => String(f).replaceAll("\\", "/").replace(/^\.\//, ""));
  const has = (re) => norm.some((f) => re.test(f));
  const s = String(subject).trim();

  if (
    has(/^app\/src\/(builtin\/(terrain-[^/]+|lighting-editor|model-viewer)|lib\/(model|terrain|image))\//) ||
    /^(terrain(\s+view(er)?)?|hd\s+(water|ground|light|popcornfx|blended)|popcornfx|foliage|water|cliff|ramp|lighting|object\s+placer|models?)\b/i.test(s)
  ) {
    return "Terrain Viewer & Rendering";
  }
  if (
    has(/^app\/src\/(lib\/audio\/|builtin\/((object|trigger|sound|campaign|ai|import|map-info|map-script|text|hex|image)-[^/]+|vjass)\/)/) ||
    /^(object|trigger|sound|campaign|ai|map[- ]script)\s+(editor|manager|previews?)\b|^import\s+manager\b/i.test(s)
  ) {
    return "Editors";
  }
  if (
    has(/^crates\/(cli|w3proj|mpq|casc)\/|^app\/src\/(headless|builtin\/mcp-server)\//) ||
    /^(mcp|w3proj|cli|unpack|pack|format)\b/i.test(s)
  ) {
    return "CLI, Formats & MCP";
  }
  if (
    has(/^app\/src\/(workbench\/|builtin\/(source-control|explorer|problems|welcome|settings-[^/]+|keybindings-[^/]+|extensions-[^/]+|checkpoints|game-[^/]+|map-project|script-resources)\/)|^app\/src-tauri\/|^crates\/backend\//)
  ) {
    return "Workbench & App";
  }
  return "Other Changes";
}

/** Selects the most recent previous tag from descending version-sorted `tags`, skipping `currentTag`. */
export function pickPreviousTag(tags, currentTag) {
  for (const t of tags) {
    const clean = String(t).trim();
    if (clean && clean !== currentTag) return clean;
  }
  return null;
}

/** Parses `git log --no-merges --format=>>>%h%x09%an%x09%s --name-only` output into commit objects. */
export function parseGitLog(raw) {
  const commits = [];
  for (const block of String(raw).split(">>>")) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const lines = trimmed.split(/\r?\n/);
    const [hash = "", author = "", subject = ""] = lines[0].split("\t");
    const files = lines.slice(1).map((l) => l.trim()).filter(Boolean);
    if (hash) commits.push({ hash: hash.trim(), author: author.trim(), subject: subject.trim(), files });
  }
  return commits;
}

/** Formats commits into grouped Markdown release notes with a Full Changelog footer. */
export function formatReleaseNotes({ commits, tag, prevTag = null, repo = "", collapseThreshold = 15 }) {
  const seen = new Set();
  const grouped = new Map(SECTIONS.map((s) => [s, []]));

  for (const c of commits) {
    if (isNoiseCommit(c)) continue;
    const subj = String(c.subject).trim();
    if (seen.has(subj)) continue;
    seen.add(subj);
    grouped.get(categorizeCommit(c)).push({ hash: c.hash, subject: subj });
  }

  let total = 0;
  for (const list of grouped.values()) total += list.length;
  const collapseLarge = total > 60;

  const footer = repo
    ? prevTag
      ? `**Full Changelog**: https://github.com/${repo}/compare/${prevTag}...${tag}`
      : `**Full Changelog**: https://github.com/${repo}/commits/${tag}`
    : "";

  if (total === 0) {
    const emptyMsg = `No user-facing changes since ${prevTag ?? "the initial commit"}.`;
    return footer ? `${emptyMsg}\n\n${footer}\n` : `${emptyMsg}\n`;
  }

  const renderBody = (maxItemsPerSection = Infinity) => {
    const parts = [];
    for (const section of SECTIONS) {
      const list = grouped.get(section);
      if (!list.length) continue;
      const shown = list.slice(0, maxItemsPerSection);
      const omitted = list.length - shown.length;
      const bullets = shown.map((c) => `- ${c.subject} (\`${c.hash}\`)`);
      if (omitted > 0) bullets.push(`- …and ${omitted} more changes`);
      if (collapseLarge && list.length > collapseThreshold) {
        parts.push(`<details>\n<summary>${section} (${list.length} changes)</summary>\n\n${bullets.join("\n")}\n\n</details>`);
      } else {
        parts.push(`### ${section}\n\n${bullets.join("\n")}`);
      }
    }
    if (footer) parts.push(footer);
    return parts.join("\n\n") + "\n";
  };

  let out = renderBody();
  if (out.length > MAX_BODY_CHARS) {
    let cap = Math.max(10, Math.floor((MAX_BODY_CHARS - footer.length) / 200));
    while (cap > 5 && out.length > MAX_BODY_CHARS) {
      cap = Math.floor(cap * 0.75);
      out = renderBody(cap);
    }
  }
  return out;
}

function repoFromRemote() {
  try {
    const url = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim();
    const m = /github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i.exec(url);
    return m ? m[1] : "";
  } catch {
    return "";
  }
}

function parseArgs(argv) {
  const opts = { tag: "", to: "HEAD", from: "", repo: process.env.GITHUB_REPOSITORY ?? "", out: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--tag") opts.tag = argv[++i] ?? "";
    else if (a === "--to") opts.to = argv[++i] ?? "HEAD";
    else if (a === "--from") opts.from = argv[++i] ?? "";
    else if (a === "--repo") opts.repo = argv[++i] ?? "";
    else if (a === "--out") opts.out = argv[++i] ?? "";
    else throw new Error(`unknown option: ${a}`);
  }
  if (!opts.tag) throw new Error("--tag is required");
  if (!opts.repo) opts.repo = repoFromRemote();
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let prevTag = opts.from || null;
  if (!prevTag) {
    const rawTags = execFileSync("git", ["tag", "--merged", opts.to, "--list", "v*", "--sort=-version:refname"], {
      encoding: "utf8",
    });
    prevTag = pickPreviousTag(rawTags.split(/\r?\n/), opts.tag);
  }
  const range = prevTag ? `${prevTag}..${opts.to}` : opts.to;
  const rawLog = execFileSync("git", ["log", "--no-merges", "--format=>>>%h%x09%an%x09%s", "--name-only", range], {
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
  });
  const notes = formatReleaseNotes({ commits: parseGitLog(rawLog), tag: opts.tag, prevTag, repo: opts.repo });
  if (opts.out) writeFileSync(opts.out, notes, "utf8");
  else process.stdout.write(notes);
}

// Run as a program, not imported (test.mjs bundles this file, so import.meta.url can't tell).
if (process.argv[1] && basename(process.argv[1]) === "release-notes.mjs") {
  main();
}
