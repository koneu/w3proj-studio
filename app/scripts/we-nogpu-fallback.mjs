// Proves we-compare's no-GPU fallback on a machine that has a GPU: `--renderer auto` asks for the hardware Vulkan driver
// (HD specs), the machine shows none, and the run has to print its one line, start the editor again with the software
// renderer (lavapipe), open the map and draw the terrain.
//
//   node scripts/we-nogpu-fallback.mjs [--slot N] [--map FILE]
//
// How the machine "has no driver": we-drive decides from the Vulkan manifests it finds (gpuIcds: every *.json of
// /usr/share/vulkan/icd.d and /etc/vulkan/icd.d other than lavapipe's lvp_icd*.json). The whole run goes inside a
// `bwrap --bind / /` that puts a folder with only lavapipe's manifests over /usr/share/vulkan/icd.d. Nothing else
// changes, so the editor's own sandbox, its display and the game are the real ones. Local only, like every World Editor
// run: it needs the installed game, Proton, Xvfb, bubblewrap and python3 with Pillow, and waits for the slot's lock.
// Exit 0: line printed, editor ran with lavapipe, terrain picture has many colours; 1: one of those is missing;
// 3: not run here (no Linux, no bwrap).

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mainCheckout } from "../../tests/gamepath.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const ICD_DIR = "/usr/share/vulkan/icd.d";

/** The spec of the check: an HD map (so auto asks for gpu), a picture of the terrain view, the minimap as the compared file. */
export function specFor(map, shot) {
  return [{
    name: "nogpu-fallback-hd",
    description: "--renderer auto asks for gpu (HD); no hardware Vulkan manifest is visible, so the run goes on with software and draws the terrain",
    input: { map },
    we: { mode: "hd", saveAccept: ["Warning"], steps: [["--shot", shot], ["--sleep", "500"]] },
    studio: { settings: { "game.graphicsMode": "hd", "terrain.minimap.regenerate": "always" }, steps: [{ mcp: "rebuild_map" }] },
    compare: [{ file: "war3mapMap.blp", as: "minimap", tolerance: 13 }],
    limit: 5,
  }];
}

/** Judges a run's output: the line, the driver the editor ran with, the picture's colours. Returns the failures. */
export function judge({ out, driver, colours }) {
  const failed = [];
  if (!/we-compare: no hardware Vulkan driver, using the software renderer/.test(out)) failed.push("we-compare printed no fallback line");
  if ((out.match(/the World Editor on 1 map \(hd\)/g) ?? []).length !== 2) failed.push("the editor wasn't started twice (gpu skipped, then software)");
  if (driver !== "lavapipe") failed.push(`the editor ran with ${driver ?? "no driver"}, not lavapipe`);
  if (!(colours > 5000)) failed.push(`the terrain picture has ${colours ?? 0} colours: it didn't draw`);
  if (!/^1 spec, 0 unexpected/m.test(out)) failed.push("the spec didn't pass");
  return failed;
}

function main() {
  const argv = process.argv.slice(2);
  const value = (flag) => { const i = argv.indexOf(flag); return i < 0 ? null : argv[i + 1]; };
  if (process.platform !== "linux" || spawnSync("bwrap", ["--version"]).status !== 0) {
    console.log("we-nogpu-fallback: skipped, needs Linux and bubblewrap");
    process.exit(3);
  }
  const main = mainCheckout(repo);
  const map = value("--map") ?? join(main, "smoketest_maps", readdirSync(join(main, "smoketest_maps")).find((n) => /GoldRush\.w3x$/.test(n)) ?? "");
  if (!existsSync(map)) { console.error(`we-nogpu-fallback: no map at ${map}`); process.exit(3); }
  const work = mkdtempSync(join(tmpdir(), "w3proj-nogpu-"));
  try {
    const icd = join(work, "icd");
    mkdirSync(icd);
    for (const n of readdirSync(ICD_DIR)) if (/^lvp_icd.*\.json$/.test(n)) copyFileSync(join(ICD_DIR, n), join(icd, n));
    if (!readdirSync(icd).length) { console.error("we-nogpu-fallback: no lavapipe manifest to leave visible"); process.exit(3); }
    const shot = join(work, "terrain.png");
    const spec = join(work, "spec.json");
    writeFileSync(spec, JSON.stringify(specFor(map, shot), null, 2));
    const slot = value("--slot");
    const r = spawnSync("bwrap", ["--bind", "/", "/", "--dev-bind", "/dev", "/dev", "--ro-bind", icd, ICD_DIR,
      process.execPath, join(here, "we-compare.mjs"), "--renderer", "auto", ...(slot ? ["--slot", slot] : []), "--work", join(work, "run"), spec],
    { encoding: "utf8", maxBuffer: 1 << 28 });
    const out = `${r.stdout}${r.stderr}`;
    process.stdout.write(out);
    let driver = null;
    try { driver = /"render":\{[^}]*"driver":"([a-z]+)"/.exec(readFileSync(join(work, "run", "we-drive", "steps.jsonl"), "utf8"))?.[1] ?? null; } catch { /* judged below */ }
    let colours = 0;
    if (existsSync(shot)) {
      const py = spawnSync("python3", ["-I", "-c", "import sys\nfrom PIL import Image\nim = Image.open(sys.argv[1]).convert('RGB')\nprint(len(set(im.getdata())))", shot], { encoding: "utf8" });
      colours = Number(py.stdout.trim()) || 0;
      copyFileSync(shot, resolve(repo, "target", "we-nogpu-fallback.png"));
    }
    const failed = judge({ out, driver, colours });
    console.log(failed.length ? `we-nogpu-fallback: FAIL\n  ${failed.join("\n  ")}` : `we-nogpu-fallback: ok (fallback line, editor on ${driver}, ${colours} colours; picture target/we-nogpu-fallback.png)`);
    process.exitCode = failed.length ? 1 : 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && basename(process.argv[1]) === "we-nogpu-fallback.mjs") main();
