// Drives the real Warcraft III World Editor (Linux, through Proton) through a list of steps given on the command
// line, as app-drive.mjs drives Studio: open a map, wait until it's shown, take pictures of the terrain view, press
// keys, click, list the windows, switch game view, close without saving. For comparing Studio with the original.
//
// LOCAL ONLY: it needs the installed game, Proton (Steam's build for the game's prefix), Xvfb, bubblewrap, a C
// compiler, python3 with python-xlib and Pillow, and Mesa's lavapipe, and is no part of CI or the commit gate. When
// one of them is missing it prints {"skipped": why} and exits 0 without starting anything.
//
//   node scripts/we-drive.mjs [options] <steps>
//
// Options:
//   --game DIR          the game's folder (default: W3PROJ_GAME, .game-path)
//   --work DIR          scratch folder (default: target/we-drive of this checkout, target/we-drive-slotN on slot N):
//                       map copies, the editor's log
//   --slot N            the World Editor slot (default W3PROJ_WE_SLOT, else 0): slot N > 0 has a farm, a Wine prefix
//                       and a lock of its own (we-setup.mjs slotPaths), so editors on two slots run at once. Its first
//                       start sets the slot up (the farm's hardlinks, a new prefix, the terms answered)
//   --alone             take every slot's lock (in ascending order, waiting for the other runs), so no other editor
//                       runs meanwhile: for --fps, whose numbers a second editor lowers (docs/testing/editor-tooling.md "Several editors")
//   --timeout S         how long --wait-ready and --close wait (default 300)
//   --screen WxH        the hidden display's size (default 1600x1000; the positions below are measured there). The
//                       editor sizes its main window by the display, the terrain view following it, which gives
//                       other view sizes (moving the window by X doesn't: the editor doesn't lay out again). It
//                       seems to keep that size in its prefix for the next run: read the view from --wait-ready
//   --frame-cap N       at most N frames a second for the editor's views (DXVK's limit; default 10, or
//                       W3PROJ_WE_FRAME_CAP; 0 = none, the old behaviour). The editor redraws all the time, and under
//                       lavapipe each frame costs the CPU (docs/testing/editor-tooling.md "Editor CPU"): settled pictures are the same
//                       bytes, but --fps counts at most N, and what times frames (an animation's phase) can differ
//   --memory-max SIZE   cap the editor's memory (all of its processes, Linux): a systemd user scope with MemoryMax=SIZE and
//                       no swap (default 20G, or W3_WE_MEMORY_MAX; "none" = no cap). A run over it is killed by the
//                       kernel and reported as "killed by the memory cap". Without systemd-run or a user session the
//                       run is uncapped, with one note (docs/testing/editor-tooling.md "Memory cap")
//   --renderer R        software (default, or W3PROJ_WE_RENDERER): Mesa's lavapipe, the same pictures on every
//                       machine; gpu: the machine's Vulkan driver (NVIDIA presents into Xvfb since driver 595), a
//                       fraction of the CPU, but pictures a few levels apart from lavapipe's (texture filtering).
//                       --wait-ready's "render" names the driver the editor really loaded
//   --keyboard LAYOUT   the display's keyboard layout (setxkbmap, e.g. de) before the editor starts. --key names keysyms,
//                       so under de the key named z is the physical key US keyboards call Y
//   --mode sd|hd|de     the editor's graphics (default hd; de = the 3.0 art): written into its preferences before the start
//   --save-accept T1,T2  titles of dialogs --save answers with Return besides the ones it knows (saveAnswer: "Reminder",
//                       and the "Warning" that the map is no longer a melee map, known by its text); another dialog still
//                       stops the save
//   --keep-prefs        leave Enforce Water Limits, Enforce Camera Boundaries and the minimap's Show Creep Camp Icon in
//                       the preferences as they are (default: written as the editor's defaults before each start, so a
//                       run doesn't depend on the last one)
//   --day-night cycle|fixed   whether the editor's day and night turn (its own default) or stand still (default fixed:
//                       a turning day changes the brightness from one run to the next, which spoils comparisons)
//   --pref S/KEY=VALUE  a key of WorldEditPreferences.txt written before each start of the editor (after we-drive's
//                       own, --keep-prefs or not), e.g. "Misc/Enforce Water Limits=false"; repeatable
//   --null-audio        give the editor an audio device that plays nowhere (Wine's ALSA driver on, ALSA's own config a
//                       "null" device in the work folder; /dev/snd, PulseAudio and PipeWire stay hidden). Without it
//                       the editor has no device and File > Preferences stops at "Unable to initialize audio device"
//   --looks-every-map   every --map and --open gets all the run's --look cameras (default: the first map only), so a
//                       --look after another map shows its camera there too (look n is row n in each map)
//   --expect-layout     --wait-ready fails ("layout": why) when the main window isn't at 4,30 1352x937 or the tool
//                       palette not at 1356,30: the layout spec clicks are measured in (we-compare passes it)
//
// Steps (in the order given; each prints one JSON line). The steps that send input (keys, the pointer, menus, saves:
// INPUT_STEPS) right after --map, --open or --start first wait for the editor as --wait-ready does ("waitedReadyMs" in
// their line): what is sent while it loads is lost.
//   --map FILE          start the editor with a copy of this map (`World Editor.exe -launch -loadfile Z:\…`)
//                       Another --map while the editor runs opens the map in it (as --open; if that fails, the editor is
//                       stopped and started again with the map: "via": "open" or "restart" says which); after a --close
//                       it starts the editor again. A module window still open from the map before (the Trigger
//                       Editor, which no close shuts here) restarts the editor instead of the open ("modulesLeft"
//                       names it): an open one changes the next map's save and takes the keys meant for the map. One display, one lock, one setup for several maps (we-compare.mjs);
//                       the --look cameras go into the first map only
//   --campaign FILE     put a copy of this campaign (.w3n) where the Campaign Editor's Open dialog lists it (the prefix's
//                       Documents/Warcraft III/Campaigns): F7, Ctrl+O, --type its file name (no path: the dialog refuses
//                       / and :), Return. A copy of the same name is replaced
//   --open FILE        open this map in the running editor (a copy in the prefix's Documents/Warcraft III/Maps; Ctrl+O, its row in
//                       the editor's Open list, OK;
//                       a "Save changes?" question about the map before is answered No: put --save before it to keep
//                       that map's changes), then --wait-ready as after --map. Each further map costs its load time,
//                       not an editor start
//   --start             start the editor without a map
//   --wait-ready        wait until the map is shown: the main window has the map's name, no dialog is open, and the
//                       terrain view has drawn. A dialog that stays open (an error, "no longer a melee map", …) is
//                       reported with its title and a picture of the screen, and the run stops, rather than hanging.
//                       The "Progress" window ("Loading Units n/300") isn't a question: it's waited for, up to --timeout
//   --compare-ready     --wait-ready, then game view on, with the day and night fixed (--day-night cycle is refused;
//                       the editor then stands at 06:00): the state to compare with Studio's lit view, app-drive's
//                       --compare-ready lit (docs/testing/pictures.md, "Comparing pictures")
//   --compare-ready-unlit  --wait-ready, then game view off and View > Lighting off: the pair of app-drive's
//                       --compare-ready unlit
//   --look SPEC         look through a camera: SPEC is x,y[,distance[,aoa[,fov[,rotation[,roll]]]]] or center[,distance…]
//                       (the terrain's centre); missing values are the editor's opening camera (3000, 304, 70, 90).
//                       Every --look of the run becomes a camera object in we-drive's copy of the map before the
//                       editor starts (unpacked with the release CLI, war3map.w3c.json changed, packed again; the
//                       map's own cameras stay, after them), and this step shows it as docs/testing/cameras-and-views.md records: the camera
//                       layer (m), its row in the palette, View Selected Camera, then waits until two pictures of
//                       the view a frame apart are the same (at most 10 s; "viewSettled"). Prints the camera, and Studio's
//                       equivalent for app-drive's --camera when there is one (we-camera.mjs)
//   --shot FILE.png     picture of the terrain view (the main window's 3D area)
//   --shot-window FILE  picture of the main window
//   --shot-screen FILE  picture of the whole display (dialogs included)
//   --clipboard FILE    the clipboard's text into FILE (what Wine gives X: its own CRLF line ends are not visible
//                       there); prints the byte count, "bytes": null with a "reason" when there is none (no owner,
//                       refused, timeout, incremental)
//   --key KEY[@MS]      press a key in the editor ("v", "Escape", "Up", "ctrl+z"; X keysym names; "A" or ":" with Shift,
//                       "+" the plus key); @MS holds it down that long (the X server's autorepeat runs meanwhile), e.g.
//                       "ctrl+Up@2000"
//   --numlock on|off|status   Num Lock as the X server holds it (it stays across editors on one display): on/off press
//                       Num_Lock only when it differs, and fail when it still does; the number pad's digits (KP_6, the
//                       nudge) want it on. Unlike a blind "--key Num_Lock" it doesn't depend on the step before
//   --click X,Y         click at a position of the display (fixed size, so positions stay put)
//   --double-click X,Y  the same, twice in a row (a list row's own dialog: Advanced > Adjust Map String IDs)
//   --drag X,Y:X,Y[@MS] press the left button at the first position, move to the second in 20 steps over MS (400) and
//                       let go (a box select, a doodad move)
//   --drag-mod MOD      hold alt, shift or ctrl (or several: ctrl+shift) during the next --drag (e.g. Alt-move on the Select tab)
//   --drag-button N     the next --drag uses mouse button 2 (middle) or 3 (right) instead of the left one
//   --drag-hold MS      the next --drag keeps the pointer still MS with the button down after the press and before the
//                       release (default 250, DEFAULT_DRAG_HOLD; 0: moves at once, the editor's per-frame reading of the
//                       pointer then decides where a box or stroke starts and ends, as drag-stroke-quick measures)
//   --move X,Y          move the pointer there without a click (e.g. to the terrain view's edge, which scrolls it)
//   --wheel N[@X,Y][+MOD]  turn the mouse wheel over the terrain view (its middle, or at X,Y of the display): N
//                       notches, positive zooms in; +ctrl (+alt, +shift) holds that key meanwhile
//   --close-modules     close the module windows open now (Sound Editor after F5, …): the next map of a run
//                       (--map/--open) starts from the map's own view, and a window left open ended one (sound-order-sort).
//                       The Sound Editor ignores its window's close: its own File > Close Module ("byMenu")
//   --windows           list the editor's windows: title, rect, and which are dialogs
//   --game-view STATE   "on", "off" or "status": the state of View > Lock to Game View Settings, read from the
//                       picture of the View menu's check mark; on/off press V until it matches, and check again.
//                       Also reports cornerRedPixels, the pinkish red of a "Game View Settings" note in the view's
//                       top-right corner (this build doesn't draw one here: it stays 0 either way)
//   --view-menu         the View menu's items, their shortcuts and check marks (read from a picture of the open menu)
//   --view NAME=STATE   set a View menu item ("Lighting=off", "Info Display=off") by clicking it, "NAME=status" reads it.
//                       With game view on the items above it are greyed: their marks then read as unchecked
//   --advanced NAME=STATE  an Advanced menu switch (Auto Cycle Random Groups, Enforce Water Height Limits, Enforce Camera
//                       Bounds, Reset Fixed Object Heights, Preserve Copied Object Height) from its check mark: "on"/"off"
//                       click it when it differs and read it again, "status" only reads ("was", "state")
//   --fps MS            how often the terrain view's picture changes during MS (it animates day and night); another
//                       editor running at the same time lowers it (use --alone), and the frame cap bounds it (printed
//                       as "frameCap"; --frame-cap 0 for the editor's own rate)
//   --idle              wait until the editor is quiet (the window set and the pictures of the palettes, dialogs and menus unchanged for 400 ms, at
//                       least 150 ms, at most --timeout (default 300 s): an error names what it waited
//                       for); prints the time and the busy part. Replaces a --sleep after a key or click that opens
//                       something (we-idle.mjs)
//   --wait-window TITLE wait until a window whose title contains TITLE is open (a dialog or palette) and has stood still for
//                       400 ms, at most --timeout (default 300 s): an error names the title. For the window a key or click
//                       just opened (F5 the Sound Editor), instead of a --sleep of its guessed opening time
//   --sleep MS          wait (the windows read every second meanwhile: a crash dialog stops the run when it comes)
//   --save FILE         save the map (Ctrl+S) and copy what the editor wrote to FILE. The dialogs it knows are answered
//                       with Return (saveAnswer: the "Reminder" about the default map name, the "Warning" that the map is
//                       no longer a melee map, --save-accept's titles); another stops the save, reported with its text
//                       (Ctrl+C into the box, read from the clipboard) and a picture
//   --save-shadows FILE as --save, through File > Calculate Shadows and Save Map instead of Ctrl+S (a plain save keeps
//                       the stored war3map.shd byte for byte); the melee notice wants --save-accept Warning
//   --export-minimap FILE   File > Export Minimap… with the dialog's defaults (256, terrain, water, doodads, Playable
//                       Area Only); the TGA it writes is copied to FILE. Another dialog is reported, not answered
//   --export-options LIST  the boxes the next --export-minimap has ticked, the others unticked: terrain, water, blight,
//                       pathing, doodads, units, regions, icons, camps, playable (e.g. "terrain,water,blight,doodads,playable");
//                       the boxes that differ from the dialog's defaults are clicked, and a picture of the dialog is
//                       printed as "optionsShot"
//   --type TEXT         type TEXT into the open dialog (else the main window), Shift where a character needs it; printable
//                       ASCII only (a text with another character types nothing and fails)
//   --close             quit without saving: closes a menu left open (by its title), closes the main window and answers
//                       "don't save" questions; a module window open goes with the editor
//                       (a crash-report dialog is never answered: the editor is killed, "crashed": true, nothing sent)
//
// Whatever happens, the editor (wineserver -k for its prefix) and the Xvfb display are stopped at the end (an uncaught
// error and a closed stdout included). Killed past that (SIGKILL), bwrap's --die-with-parent takes Proton along, and
// the next run's start kills the prefix's leftover wineserver first.
//
// Isolation (fixed, not options): the editor runs from the farm of we-setup.mjs (shared by all worktrees, one run at a
// time per slot by the slot's lock; --slot), in that folder's Wine prefix, inside bubblewrap with the whole machine mounted read-only except the
// farm, its prefix, the work folder, the runtime dir and /tmp (writableDirs), and the user's Steam prefix (the real
// install included) and every hardlink of the farm read-only within those. It shows nothing on the user's screen (a display of its
// own, 1600x1000), renders through lavapipe (--renderer) at most 10 frames a second (--frame-cap), and plays no sound: Wine's
// audio drivers are off, PulseAudio and PipeWire are pointed at nothing, and their sockets and /dev/snd are hidden.
// Before each start the editor's preferences in that prefix get no first-start questions, no interface sounds, the
// graphics mode and the day and night setting (editorPrefs); the install's text locale goes into its registry.
//
// Examples:
//   node scripts/we-drive.mjs --map ../smoketest_maps/cliff.w3m --wait-ready --shot ../target/we-shots/cliff.png --close
//   node scripts/we-drive.mjs --map m.w3x --wait-ready --game-view on --shot a.png --game-view off --shot b.png --close
//   node scripts/we-drive.mjs --map m.w3x --compare-ready --look center --shot c.png --look 1000,-500 --shot d.png --close

import { spawn, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { currentSlot, existingSlots, farmDir, gameDir, linkedFiles, missing, parseSlot, prefixDir, setup, shimPath, takeAllSlots, takeLock, userCompatData } from "./we-setup.mjs";
import { addLookCameras, fartherPark, parkingLooks, parseLook, resolveLook, studioCamera, terrainHead } from "./we-camera.mjs";
import { ensureCli } from "./appctl.mjs";
import { decodePng } from "./pic-compare.mjs";
import { waitQuiet } from "./we-idle.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const HELPER = join(here, "we-x11.py");
const SIZE = [1600, 1000];
/** ALSA's whole configuration with --null-audio: a default device that takes the sound and drops it. */
export const NULL_ALSA_CONF = "pcm.!default {\n  type null\n}\npcm.null {\n  type null\n}\n";
/** Wine's WINEDLLOVERRIDES for the editor: its audio drivers off, but ALSA's with `nullAudio` (it finds only the null device). */
export function wineOverrides(nullAudio, extra) {
  return ["winepulse.drv=d", ...(nullAudio ? [] : ["winealsa.drv=d"]), "wineoss.drv=d", extra].filter(Boolean).join(";");
}
/** Where the Vulkan loader looks for drivers' manifests. */
const ICD_DIRS = ["/usr/share/vulkan/icd.d", "/etc/vulkan/icd.d"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The layout of the main window, measured in the 1600x1000 display (the editor opens it at 4,30, 1352x937):
// the terrain view starts 152,49 into it and leaves 168 across and 93 down for the panels, toolbar and status bar.
const VIEW_INSET = { x: 152, y: 49, w: 168, h: 93 };
// The View menu: its title in the menu bar, and the check mark of "Lock to Game View Settings" in the open menu.
const VIEW_MENU = { x: 78, y: 11 };
/** In the Export Minimap dialog (from the dialog's corner) the Image File button and OK (measured 2026-11-13). The
 *  dialog opens with the editor's defaults: 256, terrain, water, doodads, Playable Area Only. */
const EXPORT_MINIMAP = { imageFile: { x: 39, y: 20 }, ok: { x: 225, y: 291 } };
/**
 * The File menu: its title in the menu bar (from the main window's corner; the same place whatever the menu holds),
 * and the items we-drive chooses, by the letter the menu underlines (a picture of the open menu, 2026-12-01). Items are
 * never clicked by position: the menu lists the recent maps above Preferences, Configure Controls, Test Map and Exit,
 * so a position measured once lands on another item later, and Test Map (Ctrl+F9) starts the game. Alt+F doesn't open
 * the menu (the keys go to the terrain view, which keeps Alt for itself), so the title is clicked and the item's
 * letter typed into the open menu. Test Map's letter is T: never one of these.
 */
export const FILE_MENU = Object.freeze({ title: Object.freeze({ x: 14, y: 11 }) });
export const FILE_MENU_KEYS = Object.freeze({ "Export Minimap": "m", "Calculate Shadows and Save Map": "h" });

/**
 * The open File menu among the editor's popup windows (`menus` as classify gives them), or null: the one that drops
 * from the File title, its left edge at the main window's and its top just under the menu bar (seen at 4,49 for a
 * main window at 4,30; the View menu drops at 65,49).
 */
export function fileMenuWindow(menus, main) {
  if (!main) return null;
  const [mx, my] = main.rect;
  return (menus ?? []).find((m) => Math.abs(m.rect[0] - mx) <= 8 && m.rect[1] >= my + 10 && m.rect[1] <= my + 30) ?? null;
}

/**
 * Why a pointer step at "X,Y" is refused, or null: a position inside the open File menu (its items move with the
 * recent maps' list; a click measured at Preferences once hit Test Map and started the game in the sandbox). Choose
 * a File menu item by its letter instead (Session.fileMenu).
 */
export function fileMenuClickProblem(point, { main, menus } = {}) {
  const menu = fileMenuWindow(menus, main);
  const m = /^(\d+),(\d+)$/.exec(String(point ?? ""));
  if (!menu || !m) return null;
  const [x, y] = [Number(m[1]), Number(m[2])];
  const [l, t, w, h] = menu.rect;
  if (x < l || y < t || x >= l + w || y >= t + h) return null;
  return `refused: ${point} is inside the open File menu (${menu.rect.join(",")}), whose items move with the recent maps' list (a click measured at Preferences once hit Test Map, which starts the game); choose the item by its letter (we-drive's FILE_MENU_KEYS) instead`;
}

/**
 * Where to click to close an open menu by its title (the title sits in the bar just above the menu's left part: the
 * View menu drops at 65,49 under its title at 82,41, Advanced at 231,49 under 258,41, a module's File menu at 94,139
 * under 109,131). A second click on the title is what closes a menu for sure: one Escape closes the drop-down but leaves
 * the menu bar active, and the main window then ignores its close (measured 2026-12-02).
 */
export function menuTitlePoint(menu) {
  return `${menu.rect[0] + 12},${menu.rect[1] - 8}`;
}

/**
 * The drop-down menus among the popup windows (`classify`'s menus) that hang from a menu bar: their top 10 to 30 px
 * under the top of the main window or of a dialog (module window), their left edge inside it. Other popups (a tooltip,
 * the one Wine shows on a message box's default button) are left out: clicking "their title" would click into the view.
 */
export function barMenus({ main, dialogs = [], menus = [] } = {}) {
  const owners = [main, ...dialogs].filter(Boolean);
  return menus.filter((m) => owners.some((o) => m.rect[1] >= o.rect[1] + 10 && m.rect[1] <= o.rect[1] + 30 && m.rect[0] >= o.rect[0] - 8 && m.rect[0] < o.rect[0] + o.rect[2]));
}

/**
 * A message box's text as Wine puts it on the clipboard for Ctrl+C (seen 2026-12-02 on the "Warning" save question):
 * dashed lines around the title, the message and the buttons ("---\nWarning\n---\nSave changes to '…'?\n---\nYes   No
 * Cancel\n---\n"). Returns { title, text, buttons } (buttons as a list), or { text } for anything else, or null for
 * nothing.
 */
export function messageBoxText(raw) {
  const s = String(raw ?? "").replace(/\r\n/g, "\n").trim();
  if (!s) return null;
  const parts = s.split(/^-{5,}$/m).map((p) => p.trim());
  // "", title, text, buttons, "" for the box's own format.
  if (parts.length === 5 && parts[0] === "" && parts[4] === "") {
    return { title: parts[1], text: parts[2], buttons: parts[3].split(/\s{2,}/).map((b) => b.trim()).filter(Boolean) };
  }
  return { text: s };
}

/**
 * The highlighted row of an open menu from a picture of it (decoded: { width, height, rgba }): the first and last
 * picture rows where most of the width is the selection's blue (48,150,250 in the hidden display), or null.
 */
export function highlightedRows(img) {
  let top = -1, bottom = -1;
  for (let y = 0; y < img.height; y++) {
    let blue = 0;
    for (let x = 0; x < img.width; x++) {
      const o = (y * img.width + x) * 4, [r, g, b] = [img.rgba[o], img.rgba[o + 1], img.rgba[o + 2]];
      if (b > 200 && r < 120 && g > 100 && g < 200) blue++;
    }
    if (blue >= img.width * 0.5) {
      if (top < 0) top = y;
      bottom = y;
    }
  }
  return top < 0 ? null : { top, bottom };
}

/**
 * The module windows whose close (WM_DELETE_WINDOW, Escape, Alt+F4 and Ctrl+Shift+W sent to them) doesn't take, and
 * which their own File > Close Module (the menu's last item) closes (measured 2026-12-02). They get no WM_DELETE_WINDOW
 * at all: after one, the window stays and its menu bar takes no click any more. Chosen with Up in the open
 * menu (no selection yet: Up selects the last item), checked in a picture to be the last row, then Return: Test Map is
 * the row above it, and its letters are never typed.
 */
export const MENU_CLOSED_MODULES = Object.freeze(new Set(["Sound Editor"]));
/** The key that shows a MENU_CLOSED_MODULES window again (the editor's own shortcut): after it, we-drive raises the X
 *  window it left under the main window (Session.reshowModule). */
export const MODULE_KEYS = Object.freeze({ F5: "Sound Editor" });

/** The File title of a module window, from its corner (the same place as the main window's). */
const MODULE_FILE_TITLE = { x: 15, y: 11 };

/**
 * The Advanced menu: its title from the main window's corner, and the switches with a check mark at the end of the
 * menu (this build, English; rows measured in a picture of the open menu, 2026-12-02: the menu drops at 231,49 for a
 * main window at 4,30, so y here is from its top). Each persists in WorldEditPreferences.txt; we-drive pins the second
 * to fourth (PINNED_PREFS).
 */
const ADVANCED_MENU = { x: 254, y: 11 };
export const ADVANCED_ITEMS = Object.freeze([
  ["Auto Cycle Random Groups", "Ctrl+G", 328], ["Enforce Water Height Limits", "Ctrl+Shift+W", 345],
  ["Enforce Camera Bounds", "Ctrl+Shift+B", 362], ["Reset Fixed Object Heights", "Ctrl+Shift+H", 379],
  ["Preserve Copied Object Height", "Ctrl+Shift+Z", 396],
].map(([item, key, y]) => Object.freeze({ item, key, y })));

/** The dialog's option boxes from its corner (x 16, a row 18 px; measured 2026-11-18 at 508,346) and which are ticked
 *  when it opens. */
export const EXPORT_BOXES = Object.freeze({
  terrain: [108, true], water: [126, true], blight: [144, false], pathing: [162, false], doodads: [180, true],
  units: [198, false], regions: [216, false], icons: [234, false], camps: [252, false], playable: [270, true],
});
/** --export-options' list: the boxes to have ticked (the others unticked), e.g. "terrain,water,blight,doodads,playable". */
export function parseExportOptions(v) {
  const names = String(v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const bad = names.filter((n) => !Object.hasOwn(EXPORT_BOXES, n));
  if (bad.length) throw new Error(`--export-options: unknown box ${bad.join(", ")} (${Object.keys(EXPORT_BOXES).join(", ")})`);
  return Object.fromEntries(Object.keys(EXPORT_BOXES).map((k) => [k, names.includes(k)]));
}
/** The boxes to click so the dialog's defaults become `options`: [x, y] from the dialog's corner. */
export function exportBoxClicks(options) {
  return Object.entries(EXPORT_BOXES).filter(([k, [, on]]) => options && options[k] !== on).map(([, [y]]) => [16, y]);
}
/** The check-mark column of the open View menu, from the menu's corner, and a row's half height. */
const VIEW_CHECK = { x: 2, w: 18, half: 8 };
/**
 * The View menu's items (this build, English): name, shortcut, and the middle of the row from the menu's top
 * (measured in a picture of the open menu, 2026-11-08). Terrain and Grid open submenus and have no check mark.
 */
export const VIEW_ITEMS = Object.freeze([
  ["Terrain", "Ctrl+T", 14], ["Foliage", "Ctrl+F", 31], ["Doodads", "Ctrl+D", 48], ["Units", "Ctrl+U", 65],
  ["Water", "W", 82], ["Blight", "H", 99], ["Shadows", "S", 116], ["Lighting", "L", 133], ["Weather", "E", 150],
  ["Sky", "K", 167], ["Fog Effects", "F", 184], ["Light Ranges", "Ctrl+Shift+L", 201], ["Bloom", "Q", 218],
  ["Ambient Occlusion", "O", 235], ["Grid", "G", 261], ["Camera Bounds", "B", 278], ["Pathing - Ground", "P", 295],
  ["Pathing - Naval", "N", 312], ["Info Display", "I", 329], ["Regions", "Ctrl+R", 346], ["Camera Objects", "Ctrl+M", 363],
  ["Lock to Game View Settings", "V", 389], ["Lock to Game Camera", "C", 406], ["Letterbox Mode", "X", 423],
  ["Snap to Game Camera", "Ctrl+Shift+C", 440], ["Free Camera Mode", "Alt+C", 457], ["Preview DoF", "Shift+C", 474],
].map(([item, key, y]) => Object.freeze({ item, key, y })));

/**
 * The check states of the View menu from a picture of its check-mark column (decoded: { width, height, rgba }, its
 * top the menu's top): an item is checked when its row has 8 or more dark pixels (the mark; the empty column is the
 * menu's light grey).
 */
export function viewChecks(column, items = VIEW_ITEMS) {
  return items.map(({ item, key, y }) => {
    let dark = 0;
    for (let row = Math.max(0, y - VIEW_CHECK.half); row < Math.min(column.height, y + VIEW_CHECK.half); row++) {
      for (let x = 0; x < column.width; x++) {
        const o = (row * column.width + x) * 4;
        if (column.rgba[o] + column.rgba[o + 1] + column.rgba[o + 2] < 200) dark++;
      }
    }
    return { item, key, checked: dark >= 8, dark };
  });
}
// The first-start dialog's Continue button, from the dialog's corner.
const WELCOME = { title: "Welcome to the Warcraft III World Editor", button: { x: 473, y: 470 } };
/** The editor's module windows: it opens those that were open when it was last closed again at the start. */
const MODULE_RECLOSE_MS = 3000;
/** How long a module window may stay after the closes before the main window is taken as raised over it. */
const MODULE_STUCK_MS = 9000;
const REOPENED_MODULES = new Set(["Trigger Editor", "Object Editor", "Sound Editor", "Import Manager", "AI Editor", "Campaign Editor", "Object Manager", "Asset Manager"]);
/** Whether a window is one of those modules. The Campaign Editor's and the AI Editor's title name their file ("Campaign
 *  Editor - [Untitled]", "AI Editor - [Untitled]" when it reopens with none), so it goes by the start of the title. */
export const isReopenedModule = (title) => REOPENED_MODULES.has(title) || /^(Campaign|AI) Editor\b/.test(title ?? "");
// The tool palette (at 1356,30 in the display): the first row of the camera layer's list, the rows' height, and
// View Selected Camera, from the palette's corner (docs/testing/cameras-and-views.md, "Applying a camera object").
const CAMERA_PALETTE = { row: { x: 40, y: 147 }, rowHeight: 13, view: { x: 120, y: 89 } };
/** The share of the view --look's wait lets change between pictures of a settled view, two in a row (we-x11 settle
 *  --still): a start location's marker turns without end (1.2 % of the view at distance 3000, 9.1 % at 800 with an
 *  idle footman beside it; the message lines scroll too), so a map with one never came out the same twice and every
 *  look waited its 10 s (branch we-batch-3); a camera move changes most of the view (branch we-batch-5). */
export const LOOK_STILL = "0.2";
/** As many looks as the palette's list shows without scrolling (it has room for more; this is what was tried). */
const MAX_LOOKS = 16;

const VALUE_STEPS = new Set(["--map", "--open", "--save", "--save-shadows", "--export-minimap", "--export-options", "--shot", "--shot-window", "--shot-screen", "--clipboard", "--campaign", "--key", "--numlock", "--type", "--click", "--double-click", "--drag", "--drag-mod", "--drag-button", "--drag-hold", "--move", "--wheel", "--game-view", "--fps", "--sleep", "--wait-window", "--look", "--view", "--advanced"]);

/** The steps that send the editor input (keys, the pointer, menus): after --map, --open or --start they wait until the
 *  editor is ready first (Session.ensureReady). */
export const INPUT_STEPS = new Set(["--key", "--numlock", "--type", "--click", "--double-click", "--drag", "--move", "--wheel", "--game-view", "--view-menu", "--view", "--advanced", "--close-modules", "--save", "--save-shadows", "--export-minimap", "--look"]);

/** The main window and the tool palette in the 1600x1000 display, where every spec's clicks were measured (docs/testing/editor-tooling.md
 *  "Layout"). */
export const LAYOUT = Object.freeze({ main: Object.freeze([4, 30, 1352, 937]), palette: Object.freeze([1356, 30]) });

/**
 * What is wrong with the editor's layout for clicks measured in LAYOUT, or null: the main window's place and size,
 * and a tool palette's corner (`main`, `palettes` as classify gives them). For --expect-layout (we-compare).
 */
export function layoutProblem(main, palettes, want = LAYOUT) {
  if (!main) return "the editor's layout can't be checked: no main window";
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (!same(main.rect, want.main)) return `the editor's main window is at ${main.rect.slice(0, 2).join(",")} ${main.rect[2]}x${main.rect[3]}, not ${want.main.slice(0, 2).join(",")} ${want.main[2]}x${want.main[3]}: the spec's clicks were measured in that layout (the 1600x1000 display; does the farm's prefix keep another window size? docs/testing/editor-tooling.md "Layout")`;
  const p = palettes.find((w) => w.rect[0] >= main.rect[0] + main.rect[2] / 2);
  if (p && !same(p.rect.slice(0, 2), want.palette)) return `the editor's tool palette is at ${p.rect.slice(0, 2).join(",")}, not ${want.palette.join(",")}: the spec's palette clicks were measured there`;
  return null;
}

/** A --pref value "Section/Key=value" into { section, key, value } (the key may hold spaces and "-"; not "="). */
export function parsePref(v) {
  const m = /^([^/[\]\r\n]+)\/([^=\r\n]+)=([^\r\n]*)$/.exec(v ?? "");
  if (!m || m[2] !== m[2].trim()) throw new Error(`--pref wants Section/Key=value ("Misc/Enforce Water Limits=false"), not ${JSON.stringify(v)}`);
  return { section: m[1], key: m[2], value: m[3] };
}
const FLAG_STEPS = new Set(["--start", "--wait-ready", "--compare-ready", "--compare-ready-unlit", "--windows", "--close-modules", "--view-menu", "--close", "--idle"]);

/** File > Open's own list (Ctrl+O), its title, and from its corner the first row and the OK button (measured 2026-11-13). */
const OPEN_DIALOG = "Open Document";
const OPEN_LIST = { row: { x: 88, y: 105 }, ok: { x: 482, y: 787 } };

/** The title of the editor's loading window ("Loading Units n/300"): it stays while a big map loads. */
const PROGRESS_TITLE = "Progress";

/**
 * The dialogs among `unknown` (those answerKnown didn't answer) that are questions: a dialog with a title, except
 * the loading window and the editor's module windows. An untitled window and the "Progress" window come and go while
 * the map loads; a module (the Trigger Editor a step opened for its JassHelper menu) stays open during a save.
 */
export function questionDialogs(unknown) {
  return unknown.filter((d) => d.title && d.title !== PROGRESS_TITLE && !isReopenedModule(d.title));
}

/**
 * What --map does: "start" when no editor is running, "open" (File > Open in the running editor, with a restart as the
 * fallback when that fails) when one is, "restart" when one is but a module window of the map before is still open
 * (`dialogs`: the editor's dialogs now). The Trigger Editor ignores every close here (WM_DELETE_WINDOW, Alt+F4, its
 * File > Close Module; checked 2026-11-19), and an open one carries into the next map: that map's wtg is saved with
 * the opened copy's file name as its map category and that category expanded (var-code), and --key goes to the
 * module instead of the main window (the water specs' "t" never reached the terrain palette: cliff type 15 in every
 * wet corner). `running`: an editor was started and hasn't exited.
 */
export function mapAction(running, dialogs = []) {
  if (!running) return "start";
  return dialogs.some((d) => isReopenedModule(d.title)) ? "restart" : "open";
}

/**
 * What File > Open does with the dialogs it meets (`dialogs` without the file dialog and the loading window): the
 * question "Save changes?" (a message box titled "Warning") is answered "n" (No), or "y" with `save`; any other titled
 * dialog is an error of the open. Returns { answer: { dialog, key } } , { error: dialog } or {} for nothing to do.
 */
export function openQuestion(dialogs, save = false) {
  const open = questionDialogs(dialogs);
  const q = open.find((d) => d.title === "Warning");
  if (q) return { answer: { dialog: q, key: save ? "y" : "n" } };
  return open.length ? { error: open[0] } : {};
}

/**
 * Whether a window is the editor's crash-report dialog (it has "Send to Blizzard" ticked and a text box; we-drive must
 * never type into it or send it). By title or class, or by the program that owns it (`program`, the file name of the
 * owning process's argv[0], best effort). Deliberately broad: a false hit only costs the run, a miss could send
 * something to Blizzard.
 *
 * Seen for real (2026-11-13, View > Light Ranges on, then the main window closed): the dialog is titled exactly
 * "Warcraft III World Editor", its class is the editor's own ("steam_app_<appid>"), and it belongs to BlizzardError.exe
 * (`-product Warcraft III World Editor -reopen …\Warcraft III Launcher.exe -attachment …\War3.dmp …`); it comes
 * after the main window is gone. So the program is what tells it apart; title and class are a fallback. A title's
 * "[…]" part (the map's path in the main window's title) is left out, and so is everything but the program's own
 * name: a folder called "we-crash-dialog" in the map's or the farm's path once made the main window count as a crash.
 */
const CRASH_TITLE = /crash|error report|bug ?report|bugsplat|blizzard error|send .*(report|blizzard)|unhandled|unexpected error|fatal|has stopped|stopped working|assert/i;
const CRASH_CLASS = /crash|blizzard.?error|bugsplat|error.?report|bug.?report/i;
const CRASH_PROCESS = /blizzarderror|blizzardcrash|crashpad|crash.?report|crash.?handler|bugsplat|errorreport|werfault/i;
export function isCrashDialog(w, program = "") {
  if (!w || w.overrideRedirect) return false;
  const title = (w.title ?? "").replace(/\[.*\]/g, "");
  return CRASH_TITLE.test(title) || CRASH_CLASS.test(w.class ?? "") || CRASH_PROCESS.test(program ?? "");
}

/** The file name of a program from a process's NUL-separated /proc/PID/cmdline (its argv[0]; Wine's are Windows
 *  paths, "Z:\…\BlizzardError.exe"). Its arguments are left out: they hold paths that may say anything. */
export function programName(cmdline) {
  const argv0 = (cmdline ?? "").split("\0")[0];
  return argv0.split(/[\\/]/).pop();
}

/** The crash dialogs among the raw window list (`programOf` gives the program name of a window's process). */
export function crashDialogs(windows, programOf = () => "") {
  return windows.filter((w) => !w.overrideRedirect && w.rect[2] > 1 && w.rect[3] > 1 && isCrashDialog(w, programOf(w)));
}

/**
 * What --close does with a dialog, `main` being the editor's main window or null. A window of another process than the
 * main window's is never answered ("crash": the real crash dialog has the editor's title and class). "Save changes?"
 * (titled "Warning") gets "n"; an untitled one or one titled like the editor gets "n" only while the editor's main
 * window is still there. With the main window gone it could be a crash reporter nobody recognised: "crash", nothing is
 * typed into it and the editor is killed. Anything else is "report".
 */
export function closeAction(dialog, main) {
  if (main && dialog.pid && main.pid && dialog.pid !== main.pid) return "crash";
  if (dialog.title === "Warning") return "no";
  const editorLike = dialog.title === "" || dialog.title.startsWith("Warcraft III World Editor");
  if (editorLike) return main ? "no" : "crash";
  return "report";
}

/** The line we-drive prints when it found the crash dialog. */
export const CRASH_MESSAGE = "the World Editor crashed; report dismissed without sending";

export const DEFAULT_MEMORY_MAX = "20G";
export const MEMORY_CAP_MESSAGE = "killed by the memory cap";

/** A memory size for systemd's MemoryMax (a number with an optional K, M, G or T; "none" or "0" = no cap, null). */
export function parseMemoryMax(v, name) {
  const t = String(v).trim();
  if (/^(none|off|0)$/i.test(t)) return null;
  if (!/^[1-9]\d*(\.\d+)?[KMGT]?$/i.test(t)) throw new Error(`${name} wants a size like 20G or 1G (or none), not "${v}"`);
  return t.toUpperCase();
}

/** The command that starts `program args` capped to `limit` (the systemd user scope; no swap), or as it is when
 *  there is no limit or no scope (`scopeOk` false: systemd-run or the user session is missing). */
export function capCommand(program, args, limit, scopeOk, unit = null) {
  if (!limit || !scopeOk) return { program, args };
  return { program: "systemd-run", args: ["--user", "--scope", "--quiet", ...(unit ? [`--unit=${unit}`] : []), "-p", `MemoryMax=${limit}`, "-p", "MemorySwapMax=0", "--", program, ...args] };
}

/** Whether a memory-capped user scope can be made here (a probe, once per process): Linux, systemd-run, a user session. */
let scopeProbe;
export function memoryScopeAvailable(run = spawnSync) {
  if (process.platform !== "linux") return false;
  if (scopeProbe === undefined) {
    try {
      const r = run("systemd-run", ["--user", "--scope", "--quiet", "-p", "MemoryMax=1G", "--", "true"], { stdio: "ignore", timeout: 15000 });
      scopeProbe = !r.error && r.status === 0;
    } catch { scopeProbe = false; }
  }
  return scopeProbe;
}

/** The kills by the memory limit counted in the cgroup of process `pid` (memory.events' oom_kill), or null when
 *  it can't be read (no cgroup v2, the scope gone). */
export function oomKills(pid, root = "/sys/fs/cgroup") {
  try {
    const line = readFileSync(`/proc/${pid}/cgroup`, "utf8").split("\n").find((l) => l.startsWith("0::"));
    if (!line) return null;
    const ev = readFileSync(join(root, line.slice(3), "memory.events"), "utf8");
    const m = /^oom_kill (\d+)$/m.exec(ev);
    return m ? Number(m[1]) : null;
  } catch { return null; }
}

/** Whether the user journal says the kernel's OOM killer killed a process of the scope `unit`. */
export function oomInJournal(unit, run = spawnSync) {
  try {
    const r = run("journalctl", ["--user", "--no-pager", "-q", "-u", `${unit}.scope`, "--since", "-1h"], { encoding: "utf8", timeout: 10000 });
    return !r.error && /killed by the OOM killer/.test(String(r.stdout));
  } catch { return false; }
}

export class EditorCrashed extends Error {
  constructor(dialogs, screen) {
    super(CRASH_MESSAGE);
    this.crashed = true;
    this.dialogs = dialogs;
    this.screen = screen;
  }
}

function programOfPid(w) {
  if (!w.pid) return "";
  try { return programName(readFileSync(`/proc/${w.pid}/cmdline`, "utf8")); } catch { return ""; }
}

/** "X,Y:X,Y[@MS]" of --drag into { from, to, ms }; the pointer positions are whole numbers of the display. */
export function parseDrag(arg) {
  const m = /^(\d+),(\d+):(\d+),(\d+)(?:@(\d+))?$/.exec(arg ?? "");
  if (!m) throw new Error("--drag wants X,Y:X,Y[@MS]");
  const ms = m[5] === undefined ? 400 : Number(m[5]);
  if (ms < 20 || ms > 60000) throw new Error("--drag: MS must be 20 to 60000");
  return { from: `${m[1]},${m[2]}`, to: `${m[3]},${m[4]}`, ms };
}

export const DRAG_MODS = Object.freeze(["alt", "shift", "ctrl"]);

/** "N[@X,Y][+MOD]" of --wheel into { n, at, mod }: N notches (not 0; positive zooms in), at a position of the display
 *  or null (the terrain view's middle), MOD (alt, shift, ctrl) held while turning or null. */
export function parseWheel(arg) {
  const m = /^(-?\d{1,4})(?:@(\d+),(\d+))?(?:\+(\w+))?$/.exec(arg ?? "");
  const n = m ? Number(m[1]) : NaN;
  if (!Number.isInteger(n) || n === 0) throw new Error("--wheel wants a whole number of notches, not 0, optionally @X,Y and +alt, +shift or +ctrl");
  if (m[4] !== undefined && !DRAG_MODS.includes(m[4])) throw new Error(`--wheel: the modifier after + must be ${DRAG_MODS.join(", ")}`);
  return { n, at: m[2] === undefined ? null : `${m[2]},${m[3]}`, mod: m[4] ?? null };
}

/**
 * How long a --drag keeps the pointer still with the button down, after the press and before the release (ms), when
 * no --drag-hold is given. The editor takes the pointer's place once a frame, not from the press and release
 * themselves: a box select pressed and moved at once began where the pointer was at the next frame, and ended where
 * it was at the last one before the release (edge-group-nudge's unit box, 20 moves over 400 ms, one run each: cap 10
 * selected the footman only, uncapped the farm only, held 250 ms both; branch we-timed-specs, 2026-11-19). 250 ms is
 * two frames and a half at the default cap of 10.
 */
export const DEFAULT_DRAG_HOLD = 250;

/** we-drive's work folder when --work isn't given: target/we-drive of this checkout for slot 0, target/we-drive-slotN for N. */
export const defaultWork = (slot) => join(repo, "target", slot ? `we-drive-slot${slot}` : "we-drive");

export function parseArgs(argv) {
  const envCap = process.env.W3PROJ_WE_FRAME_CAP;
  const opts = { game: null, work: null, timeout: 300, mode: "hd", dayNight: "fixed", saveAccept: [], renderer: process.env.W3PROJ_WE_RENDERER || "software",
    frameCap: envCap !== undefined && envCap !== "" ? parseFrameCap(envCap, "W3PROJ_WE_FRAME_CAP") : DEFAULT_FRAME_CAP };
  let dayNightGiven = false;
  const steps = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--game") opts.game = resolve(value());
    else if (a === "--work") opts.work = resolve(value());
    else if (a === "--slot") opts.slot = parseSlot(value(), "--slot");
    else if (a === "--alone") opts.alone = true;
    else if (a === "--timeout") opts.timeout = positiveNumber("--timeout", value());
    else if (a === "--mode") opts.mode = value();
    else if (a === "--save-accept") opts.saveAccept.push(...value().split(",").filter(Boolean));
    else if (a === "--screen") {
      const m = /^(\d+)x(\d+)$/.exec(value());
      if (!m) throw new Error("--screen wants WxH");
      opts.screen = [Number(m[1]), Number(m[2])];
    }
    else if (a === "--keyboard") {
      const layout = value();
      if (!/^[a-z]{2,8}(\([a-z0-9_]+\))?$/.test(layout)) throw new Error("--keyboard wants an X layout name like de or us");
      opts.keyboard = layout;
    }
    else if (a === "--keep-prefs") opts.keepPrefs = true;
    else if (a === "--frame-cap") opts.frameCap = parseFrameCap(value());
    else if (a === "--renderer") opts.renderer = value();
    else if (a === "--memory-max") opts.memoryMax = parseMemoryMax(value(), "--memory-max");
    else if (a === "--null-audio") opts.nullAudio = true;
    else if (a === "--pref") (opts.prefs ??= []).push(parsePref(value()));
    else if (a === "--expect-layout") opts.expectLayout = true;
    else if (a === "--looks-every-map") opts.looksEveryMap = true;
    else if (a === "--day-night") { opts.dayNight = value(); dayNightGiven = true; }
    else if (VALUE_STEPS.has(a)) steps.push([a, value()]);
    else if (FLAG_STEPS.has(a)) steps.push([a, null]);
    else if (a === "-h" || a === "--help") opts.help = true;
    else throw new Error(`unknown argument ${a} (see the top of we-drive.mjs)`);
  }
  // The slot's own work folder by default, so runs on two slots don't share one (slot 0: target/we-drive as before).
  if (opts.memoryMax === undefined) opts.memoryMax = parseMemoryMax(process.env.W3_WE_MEMORY_MAX || DEFAULT_MEMORY_MAX, "W3_WE_MEMORY_MAX");
  opts.work ??= defaultWork(opts.slot ?? currentSlot());
  if (!["software", "gpu"].includes(opts.renderer)) throw new Error(`--renderer (or W3PROJ_WE_RENDERER) wants software or gpu, not "${opts.renderer}"`);
  if (opts.expectLayout && opts.screen && (opts.screen[0] !== SIZE[0] || opts.screen[1] !== SIZE[1])) throw new Error("--expect-layout checks the layout of the 1600x1000 display: leave out --screen");
  for (const [step, v] of steps) if (step === "--numlock" && !["on", "off", "status"].includes(v)) throw new Error("--numlock wants on, off or status");
  if (dayNightGiven && opts.dayNight === "cycle" && steps.some(([s]) => s === "--compare-ready")) {
    throw new Error("--compare-ready takes pictures with the day and night fixed: leave out --day-night cycle");
  }
  // --drag-mod belongs to the next --drag; each --drag is parsed (and refused) here.
  let pendingMod = null, pendingButton = null, pendingExport = null, pendingHold = null;
  for (let i = 0; i < steps.length; i++) {
    const [step, v] = steps[i];
    if (step === "--drag-hold") {
      if (!/^\d{1,5}$/.test(v ?? "") || Number(v) > 10000) throw new Error("--drag-hold wants MS, 0 to 10000");
      pendingHold = Number(v);
      steps.splice(i--, 1);
    } else if (step === "--drag-button") {
      if (!["1", "2", "3"].includes(v)) throw new Error("--drag-button wants 1, 2 or 3");
      pendingButton = Number(v);
      steps.splice(i--, 1);
    } else if (step === "--drag-mod") {
      // One or more, joined by "+" ("ctrl+shift"): each held from before the press to after the release.
      if (!v.split("+").every((m) => DRAG_MODS.includes(m)) || new Set(v.split("+")).size !== v.split("+").length) throw new Error(`--drag-mod wants ${DRAG_MODS.join(", ")}, or several joined by + (ctrl+shift)`);
      pendingMod = v;
      steps.splice(i--, 1);
    } else if (step === "--export-options") {
      pendingExport = parseExportOptions(v);
      steps.splice(i--, 1);
    } else if (step === "--wheel") {
      steps[i] = [step, parseWheel(v)];
    } else if (step === "--export-minimap") {
      steps[i] = [step, { file: v, ...(pendingExport ? { options: pendingExport } : {}) }];
      pendingExport = null;
    } else if (step === "--drag") {
      steps[i] = [step, { ...parseDrag(v), ...(pendingMod ? { mod: pendingMod } : {}), ...(pendingButton && pendingButton !== 1 ? { button: pendingButton } : {}), hold: pendingHold ?? DEFAULT_DRAG_HOLD }];
      pendingMod = null;
      pendingButton = null;
      pendingHold = null;
    }
  }
  if (pendingHold !== null) throw new Error("--drag-hold needs a --drag after it");
  // A number that isn't one would wait forever (NaN never passes a deadline) or not at all.
  for (const [step, v] of steps) {
    if (step === "--sleep") positiveNumber("--sleep", v, { orEqual: true });
    else if (step === "--fps") positiveNumber("--fps", v);
  }
  if (pendingMod) throw new Error("--drag-mod needs a --drag after it");
  if (pendingButton) throw new Error("--drag-button needs a --drag after it");
  if (pendingExport) throw new Error("--export-options needs an --export-minimap after it");
  // Every look's camera goes into the map before the editor starts: parsed (and refused) here, numbered by order.
  const looks = steps.filter(([s]) => s === "--look").map(([, v]) => parseLook(v));
  if (looks.length > MAX_LOOKS) throw new Error(`at most ${MAX_LOOKS} --look steps in one run`);
  if (looks.length && steps.findIndex(([s]) => s === "--look") < steps.findIndex(([s]) => s === "--map")) {
    throw new Error("--look needs --map before it (its cameras go into the map)");
  }
  if (looks.length && !steps.some(([s]) => s === "--map")) throw new Error("--look needs --map (its cameras go into the map)");
  const firstOpen = steps.findIndex(([s]) => s === "--open"), firstStart = steps.findIndex(([s]) => s === "--map" || s === "--start");
  if (firstOpen >= 0 && (firstStart < 0 || firstStart > firstOpen)) throw new Error("--open needs --map or --start before it (it opens the map in the running editor)");
  const firstSave = steps.findIndex(([s]) => s === "--save" || s === "--save-shadows"), firstMap = steps.findIndex(([s]) => s === "--map");
  if (firstSave >= 0 && (firstMap < 0 || firstMap > firstSave)) throw new Error("--save needs --map before it (the editor saves over we-drive's copy of the map)");
  return { opts, steps, looks };
}

/**
 * Puts the looks' cameras into `copy`, a copy of a map: unpacks it with the release CLI into `project`, adds the
 * cameras to war3map.w3c.json (or makes the file), and packs it over the copy. A camera file the CLI couldn't read
 * (kept as war3map.w3c) is refused, not replaced. Two parking cameras follow the looks' (we-camera.mjs parkingLooks).
 * Returns { looks, parks }: the looks with their targets filled in, and the parking cameras (none when the terrain
 * couldn't be read). `cli` is the CLI's path, or a function taking its arguments (the tests' stand-in).
 */
export function addCamerasToMap(cli, copy, project, looks) {
  rmSync(project, { recursive: true, force: true });
  const run = typeof cli === "function" ? cli : (args) => {
    const r = spawnSync(cli, args, { encoding: "utf8", timeout: 600000 });
    if (r.status !== 0) throw new Error(`w3proj ${args[0]} failed: ${(r.stderr || r.stdout || `exit ${r.status}`).trim().split("\n").pop()}`);
  };
  // The game's TriggerData isn't needed: the triggers stay as the map has them.
  run(["unpack", copy, project, "--game", "none"]);
  // An unpack writes the terrain and placed objects split (map/terrain/); this script reads them as single files.
  if (existsSync(join(project, "map", "terrain", "terrain.json"))) run(["terrain", "merge", project]);
  const map = join(project, "map");
  const w3e = join(map, "war3map.w3e.txt");
  const head = existsSync(w3e) ? terrainHead(readFileSync(w3e, "utf8")) : null;
  const resolved = looks.map((l) => {
    if (l.center && !head) throw new Error("--look center needs the terrain's size, and the CLI couldn't read war3map.w3e");
    return resolveLook(l, head);
  });
  // Without the terrain's size there are no parking cameras: the selected camera's circle stays in the picture.
  const parks = head ? parkingLooks(head) : [];
  const json = join(map, "war3map.w3c.json"), raw = join(map, "war3map.w3c");
  let doc = null;
  if (existsSync(json)) doc = JSON.parse(readFileSync(json, "utf8"));
  else if (existsSync(raw)) throw new Error("the map's war3map.w3c can't be read by the cameras codec: not replacing it");
  writeFileSync(json, `${JSON.stringify(addLookCameras(doc, resolved, parks), null, 2)}\n`);
  run(["pack", project, "--output", copy, "--keep-objects"]);
  return { looks: resolved, parks };
}

/** The Proton build Steam uses for the game's prefix, as app/src-tauri/src/proton.rs finds it. */
export function protonFor(game) {
  const compat = userCompatData(game);
  if (!compat) throw new Error(`${game} isn't in a Steam prefix`);
  const info = readFileSync(join(compat, "config_info"), "utf8");
  const line = info.split(/\r?\n/).map((l) => l.trim()).find((l) => /\/(files|dist)\//.test(l));
  if (!line) throw new Error(`no Proton build named in ${join(compat, "config_info")}`);
  const tool = line.slice(0, line.search(/\/(files|dist)\//));
  if (!existsSync(join(tool, "proton"))) throw new Error(`the Proton build ${tool} isn't there any more`);
  const library = dirname(dirname(dirname(compat)));
  const isSteam = (p) => existsSync(join(p, "steam.sh")) || existsSync(join(p, "ubuntu12_32"));
  let steamRoot = library;
  if (!isSteam(library)) {
    const link = join(process.env.HOME ?? "", ".steam", "root");
    if (existsSync(link) && isSteam(link)) steamRoot = link;
  }
  return { tool, steamRoot, appId: basename(compat) };
}

/**
 * Mesa's software Vulkan (lavapipe, `--renderer software`: the same pictures on every machine): every lvp_icd*.json manifest in the
 * loader's folders, as distributions name it "lvp_icd.json" (Ubuntu) or per architecture ("lvp_icd.x86_64.json",
 * Debian 12, Fedora). All of them go to the loader, which takes the one of the editor's architecture. [] when none.
 */
export function lavapipeIcds(dirs = ICD_DIRS, list = (d) => readdirSync(d)) {
  const found = [];
  for (const d of dirs) {
    let names;
    try { names = list(d); } catch { continue; }
    for (const n of [...names].sort()) if (/^lvp_icd.*\.json$/.test(n)) found.push(posix.join(d, n));
  }
  return found;
}

/** The Vulkan drivers' manifests other than lavapipe's (NVIDIA's, Mesa's hardware ones): what `--renderer gpu` gives
 *  the loader, so a machine without a usable GPU fails to start rather than falling back to software unseen. */
export function gpuIcds(dirs = ICD_DIRS, list = (d) => readdirSync(d)) {
  const found = [];
  for (const d of dirs) {
    let names;
    try { names = list(d); } catch { continue; }
    for (const n of [...names].sort()) if (/\.json$/.test(n) && !/^lvp_icd/.test(n)) found.push(posix.join(d, n));
  }
  return found;
}

/** The default frames a second of the editor's views (`--frame-cap`; W3PROJ_WE_FRAME_CAP overrides, 0 = uncapped). */
export const DEFAULT_FRAME_CAP = 10;

/** `--frame-cap`'s value: a whole number of frames a second, 0 for none. */
export function parseFrameCap(v, what = "--frame-cap") {
  const s = String(v ?? "").trim();
  if (!/^\d{1,4}$/.test(s)) throw new Error(`${what} wants a whole number of frames a second (0: no cap), not "${v}"`);
  return Number(s);
}

/**
 * The rendering part of the editor's environment: which Vulkan drivers the loader sees (`renderer` "software":
 * lavapipe, "gpu": the hardware ones) and DXVK's frame limit (`frameCap` > 0: DXVK_FRAME_RATE; 0 sets it to 0, which
 * DXVK reads as no limit, so a cap in the caller's own environment doesn't leak in). docs/testing/editor-tooling.md "Editor CPU".
 */
export function renderEnv({ renderer = "software", frameCap = DEFAULT_FRAME_CAP } = {}, icds = { software: lavapipeIcds, gpu: gpuIcds }) {
  if (!["software", "gpu"].includes(renderer)) throw new Error(`--renderer wants software or gpu, not "${renderer}"`);
  const files = icds[renderer]().join(":");
  return { VK_ICD_FILENAMES: files, VK_DRIVER_FILES: files, DXVK_FRAME_RATE: String(frameCap) };
}

/** Which Vulkan driver a process has loaded, from its /proc/PID/maps text: "lavapipe", "nvidia" (its ICD is
 *  libGLX_nvidia), "other" for another Mesa driver (libvulkan_*), null for none (yet). --wait-ready reports it. */
export function vulkanDriver(maps) {
  const text = String(maps ?? "");
  if (/\/libvulkan_lvp\.so/.test(text)) return "lavapipe";
  if (/\/libGLX_nvidia\.so/.test(text)) return "nvidia";
  if (/\/libvulkan_[a-z0-9]+\.so/.test(text)) return "other";
  return null;
}

/** Whether util-linux's setpriv is there (it is on every usual distribution). */
const hasSetpriv = () => spawnSync("setpriv", ["--version"], { stdio: "ignore" }).status === 0;

/**
 * How Xvfb is started: through `setpriv --pdeathsig KILL`, which execs it in the same process (the pid we-drive
 * keeps is Xvfb's) with the kernel's death signal set, so a we-drive killed past its cleanup (SIGKILL) doesn't leave
 * the display behind. Without setpriv, plainly.
 */
export function xvfbCommand(args, setpriv = hasSetpriv()) {
  return setpriv ? ["setpriv", ["--pdeathsig", "KILL", "--", "Xvfb", ...args]] : ["Xvfb", args];
}

/** The sandbox's $XDG_CACHE_HOME: in the farm's prefix folder (writable there, shared by the runs like the prefix). */
export const sandboxCache = () => join(prefixDir(), "cache");

/** The Proton build's wineserver: `files/bin` (newer builds) or `dist/bin` (older ones, as protonFor accepts), or null. */
export function wineserverPath(tool, exists = existsSync) {
  for (const sub of ["files", "dist"]) {
    const p = posix.join(tool, sub, "bin", "wineserver");
    if (exists(p)) return p;
  }
  return null;
}

const WINE_SERVICES = new Set(["wineserver", "services.exe", "winedevice.exe", "plugplay.exe", "svchost.exe", "rpcss.exe", "explorer.exe", "conhost.exe"]);

function readNul(file) {
  try {
    return readFileSync(file, "utf8").split("\0").filter((s) => s !== "");
  } catch {
    return null;
  }
}

const normalizePrefix = (p) => String(p ?? "").replace(/\/+$/, "");

/** Processes (of this user) whose WINEPREFIX is strictly `prefix` (never the user's Steam prefix or another slot's). */
export function prefixProcesses(prefix, procRoot = "/proc", { ignorePids = null } = {}) {
  const target = normalizePrefix(prefix);
  if (!target || !existsSync(procRoot)) return [];
  const found = [];
  for (const name of readdirSync(procRoot)) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (ignorePids?.has(pid)) continue;
    const cmdline = readNul(join(procRoot, name, "cmdline"));
    if (!cmdline || cmdline.length === 0) continue;
    const environ = readNul(join(procRoot, name, "environ"));
    if (!environ) continue;
    const wp = environ.find((e) => e.startsWith("WINEPREFIX="))?.slice(11);
    if (!wp || normalizePrefix(wp) !== target) continue;
    found.push({ pid, cmdline });
  }
  return found;
}

/** Whether `procs` (from `prefixProcesses`) holds only Wine's own services (like proton.rs `only_wine_services_left`). */
export function onlyWineServicesLeft(procs) {
  if (!procs.length) return false;
  return procs.every(({ cmdline }) => {
    const first = (cmdline[0] ?? "").toLowerCase().split(/[\\/]/).pop();
    if (!WINE_SERVICES.has(first)) return false;
    if (first === "explorer.exe") return (cmdline[1] ?? "").toLowerCase().startsWith("/desktop");
    return true;
  });
}

/** A Linux path as the Windows program sees it. */
/** The folder the editor's Open list shows: the prefix's Documents/Warcraft III/Maps. */
export const openMapsDir = () => join(prefixDir(), "pfx", "drive_c", "users", "steamuser", "Documents", "Warcraft III", "Maps");
/** The name of the n-th opened copy there: unique per open, so the editor's title says which map it shows. */
/** The folder the Campaign Editor's Open dialog starts in (it takes a bare file name only: no path, no drive). */
export const openCampaignsDir = () => join(prefixDir(), "pfx", "drive_c", "users", "steamuser", "Documents", "Warcraft III", "Campaigns");
export const openCopyName = (n, map) => `we-open-${n}-${basename(map)}`;
export const winePath = (p) => `Z:${p.split("/").join("\\")}`;

/**
 * The text locale we-drive runs the editor in, from the install's .build.info tags ("enUS text?"): enUS, the only
 * one it can drive (it finds dialogs by their English titles: "Warning", "Reminder", "Save As", "Open Document",
 * "Progress", the View menu's rows). An install with enUS among its text locales gets enUS; one without (or no tag at
 * all) is refused with the locales it has, rather than run into dialogs it can't read.
 */
export function textLocale(buildInfo) {
  const have = [...new Set([...buildInfo.matchAll(/\b([a-z]{2}[A-Z]{2}) text\?/g)].map((m) => m[1]))];
  if (have.includes("enUS")) return "enUS";
  throw new Error(`we-drive needs the game's English text (enUS): it finds the editor's dialogs by their English titles, and this install has ${have.length ? have.join(", ") : "no text locale named in .build.info"}`);
}

function x11(display, ...args) {
  const r = spawnSync("python3", ["-I", HELPER, "--display", display, ...args.map(String)], { encoding: "utf8", timeout: 120000 });
  if (r.status !== 0) throw new Error(`we-x11 ${args[0]}: ${(r.stderr || r.stdout || "").trim().split("\n").pop()}`);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

/** A process's state letter from /proc/PID/stat ("R", "S", "Z" a zombie, …), null when there's no such process, "?"
 *  when it couldn't be read for another reason (not taken as gone). */
export function procState(pid, read = (p) => readFileSync(p, "utf8")) {
  let stat;
  try { stat = read(`/proc/${pid}/stat`); } catch (e) { return e?.code === "ENOENT" || e?.code === "ESRCH" ? null : "?"; }
  // "PID (comm) S …": the name may hold spaces and parentheses, so the state follows the last ")".
  const m = /\)\s+(\S)/.exec(stat.slice(stat.lastIndexOf(")")));
  return m ? m[1] : null;
}

/** Whether a process is gone for good: no such process, or a zombie (dead, only not reaped yet). */
export const procGone = (pid, read) => { const s = procState(pid, read); return s === null || s === "Z" || s === "X"; };

/**
 * Waits for a child process's exit (its "exit" event, marked by the Session as child.exited), up to `ms`. Returns
 * true when it exited. The event comes only when the event loop turns, so this awaits instead of checking a flag.
 */
export async function waitExit(child, ms, clock = { now: Date.now, sleep }) {
  for (const end = clock.now() + ms; !child.exited; ) {
    if (clock.now() >= end) return false;
    await clock.sleep(50);
  }
  return true;
}

/** A number option's value: finite and above `min` (or at least it, with `orEqual`), else a clear error. */
export function positiveNumber(name, v, { orEqual = false, min = 0 } = {}) {
  const n = Number(v);
  if (typeof v !== "string" || v.trim() === "" || !Number.isFinite(n) || (orEqual ? n < min : n <= min)) {
    throw new Error(`${name} wants a number ${orEqual ? "of at least" : "above"} ${min}, not "${v}"`);
  }
  return n;
}

/** The Reforged switches of the editor's preferences, one per kind of asset. */
const ASSET_KINDS = ["Buildings", "Environment", "EnvOld", "Heroes", "Icons", "Textures", "Units", "Vfx"];

/**
 * The [Misc] keys we-drive sets in WorldEditPreferences.txt: no first-start questions, no interface sounds, the
 * graphics mode (`sd`, `hd` or `de`: assetMode 0, 1, 2 decides, hd and the per-kind switches follow; see docs/testing/editor-tooling.md),
 * and whether the editor's day and night turn (`cycle`) or stand still (`fixed`).
 */
export function editorPrefs(mode, dayNight, keep = false) {
  if (!["sd", "hd", "de"].includes(mode)) throw new Error("--mode wants sd, hd or de");
  if (dayNight !== "cycle" && dayNight !== "fixed") throw new Error("--day-night wants cycle or fixed");
  const on = mode === "sd" ? "0" : "1";
  const am = mode === "de" ? "2" : on;
  return {
    "Has Been Run": "true",
    "Editor User Interface Sound": "0",
    "Play Splash Sound": "0",
    assetMode: am,
    hd: on,
    ...Object.fromEntries(ASSET_KINDS.map((k) => [k, on])),
    "Fixed Day Night Cycle": dayNight === "fixed" ? "1" : "0",
    ...(keep ? {} : PINNED_PREFS),
  };
}

/**
 * The [Misc] toggles a spec may change and the editor persists (Enforce Water Limits, Enforce Camera Boundaries),
 * pinned to the editor's defaults before each start so a run doesn't depend on what the last one left. The editor
 * writes a switched-off Enforce Water Limits as "false", so the default is written as "true". The other View menu
 * toggles (Grid, Camera Bounds, pathing, ...) aren't kept in the preferences file: they start as the editor's own.
 * "Reset Fixed Z When Moving Objects" is the switch Ctrl+Shift+H toggles (unit-heights; seen 2026-11-17: false before,
 * true after one press, and kept by the next start when not pinned): pinned to false, what the farm's prefix held
 * through the runs the specs were written in. "Visible UI Elements" is a bit set of the windows the editor shows again
 * at its start: 11 in every farm's prefix through the spec runs; a run that closed the editor with the Campaign Editor
 * open left 75 (bit 64), after which every start reopened it, the close of answerKnown didn't shut it, and the specs'
 * --key went into it ("t" typed into the campaign's name: no terrain palette, nothing painted; branch we-recheck-onhold,
 * 2026-11-20). "<Kind> Editor Divider Position" is where the Object Editor's tab splits its object tree from the field
 * list: 180 (the editor's default) in every prefix through the spec runs; slot 0's had 976 for Abilities and Units on
 * 2026-12-02, the field list started at x 1105, and the specs' clicks at x 380 (oe-typed-limits, skin-fields-rename)
 * landed in the tree: the value dialog never opened. `--keep-prefs` leaves these as they are.
 */
export const PINNED_PREFS = Object.freeze({
  "Enforce Water Limits": "true", "Enforce Camera Boundaries": "1", "Reset Fixed Z When Moving Objects": "false", "Visible UI Elements": "11",
  ...Object.fromEntries(["Ability", "Buff", "Destructable", "Doodad", "Item", "Unit", "Upgrade"].map((k) => [`${k} Editor Divider Position`, "180"])),
});

/**
 * The [Object Editor] switch pinned the same way: File > Preferences' Allow negative values, which a spec sets with
 * "prefs" (oe-typed-limits, paste-negative-reals; --pref, applied after these) and the editor then keeps: slot 0's
 * prefix still had it on from negative-typed-allow-true on 2026-12-02. Off, as the specs without prefs were measured.
 */
export const PINNED_OBJECT_EDITOR_PREFS = Object.freeze({ "Allow Negative Values": "false" });

/**
 * The [Minimap] toggle pinned the same way: the editor keeps the "Show Creep Camp Icon" box under the minimap as it
 * was left, so a spec's click on it ticked it in one run and unticked it in the next (the "first click doesn't take
 * half of the time" of docs/testing/doodads-and-units.md: measured 2026-11-17, six runs alternating, the click took every time). Unticked,
 * as a fresh prefix starts. `--keep-prefs` leaves it as it is.
 */
export const PINNED_MINIMAP_PREFS = Object.freeze({ "Show Creep Camps": "false" });

/** The editor's preferences text with we-drive's keys set: [Misc] always, [Minimap] unless kept, and [Recent Documents]
 *  emptied unless kept. The File menu lists the recent maps (each run's copies: seven after a day of runs, more on)
 *  above Preferences, Configure Controls, Test Map and Exit, so every item below the list moves 17 px down with each
 *  entry: a click measured at File > Preferences (54,419) hit Test Map, which started the game (Warcraft III.exe) in
 *  the sandbox, and one at 54,369 opened a recent map (branch we-batch-3, 2026-11-20). Emptied, the list holds what
 *  this run opened. */
export function withEditorPrefs(text, mode, dayNight, keep = false) {
  const misc = setPrefs(text, "Misc", editorPrefs(mode, dayNight, keep));
  // [Last Minimap Export] (File, Options as a bit set, Size, Smoothing) is the Export Minimap dialog as the last export left it:
  // the boxes --export-minimap clicks are measured from the dialog's defaults, which a fresh prefix has (an export with Include Creep
  // Camp Icons ticked left it ticked, the next run's click unticked it and exported no camps; branch feat/minimap-camps).
  if (keep) return misc;
  const pinned = setPrefs(setPrefs(misc, "Minimap", PINNED_MINIMAP_PREFS), "Object Editor", PINNED_OBJECT_EDITOR_PREFS);
  return clearPrefs(clearPrefs(pinned, "Recent Documents"), "Last Minimap Export");
}

/** Removes every key of one section of an INI-like text (the section's head stays); every other line as it was. */
export function clearPrefs(text, section) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `[${section}]`);
  if (start < 0) return text;
  let end = lines.findIndex((l, i) => i > start && /^\[.*\]\s*$/.test(l.trim()));
  if (end < 0) end = lines.length;
  return [...lines.slice(0, start + 1), ...lines.slice(start + 1, end).filter((l) => !l.includes("=")), ...lines.slice(end)].join(eol);
}

/** The preferences text with the --pref keys ([{ section, key, value }], parsePref) set over it, in their sections; a
 *  later --pref of the same key wins. Applied after we-drive's own keys, --keep-prefs or not. */
export function withExtraPrefs(text, prefs) {
  const bySection = new Map();
  for (const p of prefs) bySection.set(p.section, { ...(bySection.get(p.section) ?? {}), [p.key]: p.value });
  let out = text;
  for (const [section, values] of bySection) out = setPrefs(out, section, values);
  return out;
}

/**
 * Sets keys in one section of an INI-like text (the editor's preferences): a key that is there gets the new value in
 * its place, a missing one goes at the end of the section, a missing section at the end of the text. Every other
 * line stays as it was, line endings included.
 */
export function setPrefs(text, section, values) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.length ? text.split(/\r?\n/) : [];
  const head = `[${section}]`;
  let start = lines.findIndex((l) => l.trim() === head);
  if (start < 0) {
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    if (lines.length) lines.push("");
    lines.push(head);
    start = lines.length - 1;
    lines.push("");
  }
  let end = lines.findIndex((l, i) => i > start && /^\[.*\]\s*$/.test(l.trim()));
  if (end < 0) end = lines.length;
  const left = new Map(Object.entries(values));
  for (let i = start + 1; i < end; i++) {
    const eq = lines[i].indexOf("=");
    if (eq < 0) continue;
    const key = lines[i].slice(0, eq);
    if (left.has(key)) { lines[i] = `${key}=${left.get(key)}`; left.delete(key); }
  }
  // New keys after the section's last key, before the blank line that ends it.
  let at = end;
  while (at > start + 1 && lines[at - 1] === "") at--;
  lines.splice(at, 0, ...[...left].map(([k, v]) => `${k}=${v}`));
  return lines.join(eol);
}

/** Sorts the editor's windows: the main window, the palettes, and everything else (dialogs). */
export function classify(windows) {
  const visible = windows.filter((w) => !w.overrideRedirect && w.rect[2] > 1 && w.rect[3] > 1);
  const main = visible.find((w) => w.title.startsWith("Warcraft III World Editor") && w.rect[2] > 800) ?? null;
  const palettes = visible.filter((w) => w !== main && /Palette$/.test(w.title));
  const dialogs = visible.filter((w) => w !== main && !palettes.includes(w));
  const menus = windows.filter((w) => w.overrideRedirect && w.rect[2] > 1 && w.rect[3] > 1);
  return { main, palettes, dialogs, menus };
}

/** How long a killed or closed editor's processes get to go before the next start (bwrap's exit, wineserver -w). */
const EXIT_WAIT_MS = 20000;
/** A save that wrote nothing while no dialog was open for this long has failed (a refused or no-op save). */
const SAVE_IDLE_MS = 90000;
/** How long the locale's `reg` may take (a new prefix's first Wine start included; it took under 30 s). */
const LOCALE_MS = 120000;
/** --close types "n" into a dialog again only this long after the last time, and at most this often. */
const CLOSE_RETYPE_MS = 5000;
const CLOSE_TYPES = 3;
/** --close sends the main window's close again (after an Escape) when it is still there with nothing asked this long after. */
const CLOSE_RESEND_MS = 5000;
/** How often --save tries to read a dialog's text (one poll each) before it reports the dialog without it. */
const SAVE_TEXT_TRIES = 3;

/**
 * The dialogs --save answers, with the key it answers them by, or null for one it reports (with its text) and stops at:
 * - "Reminder": the map still has the default name ("Just another Warcraft III map"); Return keeps it and saves.
 * - "Warning" saying "This map is no longer considered a melee map because: …" (custom unit data, start positions);
 *   Return is its OK and the save goes on. Known by its text (dialogText): a "Warning" saying something else is reported.
 * - any title of --save-accept (`accept`), whatever it says.
 */
export function saveAnswer(title, text, accept = []) {
  if (title === "Reminder" || accept.includes(title)) return "Return";
  if (title === "Warning" && /no longer considered a melee map/i.test(text ?? "")) return "Return";
  return null;
}

/** A saved file that stood still this long and still isn't a whole MPQ is reported, not copied. */
const SAVE_NOT_MPQ_MS = 10000;
/** How many dialog pictures of earlier runs stay in the work folder (pruneArtefacts). */
const KEEP_DIALOG_SHOTS = 20;

/**
 * Whether `buf` (a file's first bytes; `size` the whole file's) holds a whole MPQ archive as far as its header tells:
 * the header "MPQ\x1A" at a multiple of 512 (a map has its 512-byte HM3W header first), and the hash and block
 * tables it names inside the file. A file the editor is still writing fails this. (A sanity check of the save, not a
 * parser: the CLI and the app read the archive.)
 */
export function isWholeMpq(buf, size) {
  for (let off = 0; off + 32 <= buf.length; off += 512) {
    if (buf.readUInt32LE(off) !== 0x1a51504d) continue;
    const headerSize = buf.readUInt32LE(off + 4);
    if (headerSize < 32) return false;
    const hashPos = buf.readUInt32LE(off + 16), blockPos = buf.readUInt32LE(off + 20);
    const hashCount = buf.readUInt32LE(off + 24), blockCount = buf.readUInt32LE(off + 28);
    const room = size - off;
    return hashCount > 0 && hashPos + hashCount * 16 <= room && blockPos + blockCount * 16 <= room;
  }
  return false;
}

/** isWholeMpq of a file on disk (its first 1 MB read). */
export function fileIsWholeMpq(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const size = statSync(file).size;
    const buf = Buffer.alloc(Math.min(size, 1 << 20));
    const n = readSync(fd, buf, 0, buf.length, 0);
    return isWholeMpq(buf.subarray(0, n), size);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Clears what earlier runs left in the work folder: the exported minimaps' TGAs (copied to their destination
 * already) and all but the newest `keep` dialog pictures (the latest stay as evidence of a failed run, e.g. an earlier
 * mode of the same we-compare). Only we-drive's own file names; nothing else in the folder is touched.
 */
export function pruneArtefacts(work, keep = KEEP_DIALOG_SHOTS) {
  let names;
  try { names = readdirSync(work); } catch { return []; }
  const removed = [];
  const rm = (n) => { try { rmSync(join(work, n), { force: true }); removed.push(n); } catch { /* left */ } };
  for (const n of names) if (/^minimap-\d+\.tga$/.test(n)) rm(n);
  const shots = names.filter((n) => /^dialog-[a-z]+-\d+\.png$/.test(n))
    .map((n) => { try { return { n, t: statSync(join(work, n)).mtimeMs }; } catch { return null; } })
    .filter(Boolean)
    .sort((a, b) => b.t - a.t || b.n.localeCompare(a.n));
  for (const { n } of shots.slice(keep)) rm(n);
  return removed;
}

/**
 * One run's editor and display. `deps` replaces the outside world in the tests: `proton` (else protonFor), `x11`
 * (the helper: (args…) => its JSON), `spawnWine`, `wineserver`, `procGone`, and a clock { now, sleep }.
 */
export class Session {
  constructor(opts, game, deps = {}) {
    this.opts = opts;
    this.game = game;
    this.deps = deps;
    this.proton = deps.proton ?? protonFor(game);
    this.clock = deps.clock ?? { now: Date.now, sleep };
    if (deps.x11) this.x11Impl = deps.x11;
    if (deps.spawnWine) this.spawnWine = deps.spawnWine;
    if (deps.wineserver) this.wineserver = deps.wineserver;
    this.procGone = deps.procGone ?? procGone;
    this.procRoot = deps.procRoot ?? "/proc";
    this.killPid = deps.kill ?? ((pid, sig) => process.kill(pid, sig));
    this.display = null;
    this.xvfb = null;
    this.xvfbExited = false;
    this.editor = null;
    this.editorExited = false;
    this.mapName = null;
    this.startedAt = 0;
    // Whether waitReady has seen the editor ready since its last start or open (ensureReady).
    this.ready = false;
    // The module windows closed through their File > Close Module whose X window stays mapped (closeModuleByMenu).
    this.menuClosed = new Map();
    this.menuTried = new Set();
    this.clicked = new Map();
    this.log = join(opts.work, "editor.log");
  }

  /**
   * Input steps (--key, --type, --click, a menu, …) right after --map, --open or --start wait for the editor first, as
   * --wait-ready does: what is sent before it has loaded is lost (measured 2026-12-02: Ctrl+Shift+H right after --map
   * didn't toggle Reset Fixed Object Heights, the same after --wait-ready did). Returns null when the editor was ready
   * already (or isn't running: the step then says so itself), else waitReady's result; a wait that fails is an error.
   */
  async ensureReady() {
    if (this.ready || !this.running()) return null;
    const r = await this.waitReady();
    if (!r.ready) {
      const why = r.timeout ? `not ready within ${r.timeout} s` : r.layout ? r.layout : `a dialog stayed open (${(r.dialogs ?? []).map((d) => d.title || "(untitled)").join(", ")})`;
      throw new Error(`the editor wasn't ready for this step: ${why} (see ${r.screen})`);
    }
    return r;
  }

  now() { return this.clock.now(); }
  wait(ms) { return this.clock.sleep(ms); }

  /** Whether the run's Xvfb is gone (its exit event, or dead by /proc while the event loop hasn't turned yet). */
  xvfbDead() {
    if (this.xvfbExited) return true;
    return !!this.xvfb?.pid && this.procGone(this.xvfb.pid);
  }

  /** The X11 helper on the run's display. A dead Xvfb is said as such (the helper's guard would call the display
   *  "not an Xvfb"). */
  x(...args) {
    const died = (why) => new Error(`Xvfb died (display ${this.display}, ${this.xvfb.signalCode ?? `exit ${this.xvfb.exitCode}`}${why ? `; ${why}` : ""})`);
    if (this.xvfb && this.xvfbDead()) throw died();
    try {
      return this.x11Impl ? this.x11Impl(...args) : x11(this.display, ...args);
    } catch (e) {
      if (this.xvfb && this.xvfbDead()) throw died(e.message);
      throw e;
    }
  }

  async startDisplay() {
    const size = this.opts.screen ?? SIZE;
    const [cmd, args] = xvfbCommand(["-displayfd", "3", "-screen", "0", `${size[0]}x${size[1]}x24`, "-nolisten", "tcp"]);
    const env = { ...process.env };
    delete env.WINEPREFIX;
    const xvfb = spawn(cmd, args, { env, stdio: ["ignore", "ignore", "ignore", "pipe"] });
    this.xvfb = xvfb;
    xvfb.on("exit", () => { this.xvfbExited = true; });
    const n = await new Promise((ok, fail) => {
      let got = "";
      const t = setTimeout(() => fail(new Error("Xvfb didn't start")), 15000);
      xvfb.stdio[3].on("data", (d) => {
        got += d;
        if (got.includes("\n")) { clearTimeout(t); ok(got.trim()); }
      });
      xvfb.on("exit", (code) => { clearTimeout(t); fail(new Error(`Xvfb exited (${code})`)); });
    });
    this.display = `:${n}`;
    // Another keyboard layout, before the editor starts (Wine reads it then): `--key` names keysyms, so with "de" the
    // key named z is the one US keyboards call Y.
    if (this.opts.keyboard) {
      const r = spawnSync("setxkbmap", ["-display", this.display, this.opts.keyboard], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`setxkbmap ${this.opts.keyboard} failed: ${r.stderr || r.error?.message || r.status}`);
    }
  }

  /** How the editor renders: the asked renderer and frame cap, and the Vulkan driver its main window's process has
   *  loaded (null when /proc can't tell), so a run on the GPU that fell back to software shows. */
  renderInfo(main) {
    let driver = null;
    try { if (main?.pid) driver = vulkanDriver(readFileSync(`/proc/${main.pid}/maps`, "utf8")); } catch { /* gone or not ours */ }
    return { renderer: this.opts.renderer ?? "software", frameCap: this.opts.frameCap ?? DEFAULT_FRAME_CAP, driver };
  }

  /** The folders the editor's processes may write (everything else of the machine is mounted read-only): the farm
   *  (its copied CASC indices, shmem and ecache; its hardlinks are mounted read-only again after it), the farm's Wine
   *  prefix, the run's work folder (the map copies the editor saves over, the minimap it exports), the runtime dir
   *  (sockets) and /tmp (wineserver's socket in /tmp/.wine-<uid>, the X server's socket). */
  writableDirs() {
    const run = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid()}`;
    // opts.inPlace (we-launch.mjs): the editor saves over the map itself, so the map's folder is writable too (the editor
    // writes a "<map>Temp" folder beside it). we-launch has checked the folder (inPlaceProblem).
    const own = this.opts.inPlace && this.copy ? [dirname(resolve(this.copy))] : [];
    return [...new Set([farmDir(), prefixDir(), resolve(this.opts.work), ...own, run, "/tmp"])].filter((p) => existsSync(p));
  }

  /** The environment and the sandbox the editor's processes run in. `verb` is Proton's: "run" (sets the prefix up
   *  first), or "runinprefix" as the app starts the editor (proton.rs `command`; we-launch.mjs's opts.editorVerb). */
  sandboxed(program, args, verb = "run") {
    const user = userCompatData(this.game);
    const run = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid()}`;
    const ro = [user, ...linkedFiles()];
    const fdArgs = Buffer.from(ro.flatMap((p) => ["--ro-bind", p, p]).map((s) => `${s}\0`).join(""));
    // The whole machine read-only (Wine's Z: drive is /), then only what the editor must write.
    const bw = ["--ro-bind", "/", "/"];
    for (const p of this.writableDirs()) bw.push("--bind", p, p);
    bw.push("--dev-bind", "/dev", "/dev", "--proc", "/proc",
      // No sound: no ALSA devices, no PulseAudio or PipeWire sockets.
      "--tmpfs", "/dev/snd",
      // No network: nothing of this machine (a crash report included) can leave it. The editor works offline.
      "--unshare-net",
      // When we-drive dies (SIGKILL, OOM) its Proton goes with it; the editor's Wine processes that outlive it are
      // killed by the next run's `wineserver -k` (start()). Not --unshare-pid: the crash check reads /proc/<pid>.
      "--die-with-parent");
    for (const p of ["pulse"]) if (existsSync(join(run, p))) bw.push("--tmpfs", join(run, p));
    for (const p of ["pipewire-0", "pipewire-0-manager"]) if (existsSync(join(run, p))) bw.push("--ro-bind", "/dev/null", join(run, p));
    if (verb !== "run" && verb !== "runinprefix") throw new Error(`we-drive: Proton verb ${verb} isn't run or runinprefix`);
    bw.push("--args", "3", join(this.proton.tool, "proton"), verb, program, ...args);
    const env = { ...process.env };
    delete env.WINEPREFIX;
    delete env.PIPEWIRE_REMOTE;
    // Never the desktop: the editor opens on its own Xvfb or not at all.
    delete env.WAYLAND_DISPLAY;
    delete env.XAUTHORITY;
    if (!this.display || !/^:\d+$/.test(this.display)) throw new Error("we-drive: no Xvfb display of its own, refusing to start the editor");
    Object.assign(env, {
      DISPLAY: this.display,
      STEAM_COMPAT_DATA_PATH: prefixDir(),
      STEAM_COMPAT_CLIENT_INSTALL_PATH: this.proton.steamRoot,
      SteamAppId: this.proton.appId,
      SteamGameId: this.proton.appId,
      ...renderEnv({ renderer: this.opts.renderer, frameCap: this.opts.frameCap }),
      WINEDEBUG: "-all",
      // English system dialogs whatever the user's language, so their buttons' keys are known ("n" is No).
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      WINEDLLOVERRIDES: wineOverrides(!!this.opts.nullAudio, process.env.WINEDLLOVERRIDES),
      PULSE_SERVER: "unix:/nonexistent",
      PIPEWIRE_RUNTIME_DIR: "/nonexistent",
      LD_PRELOAD: shimPath(),
      // The home folder is read-only in the sandbox: caches go into the farm's prefix folder. Proton-GE's protonfixes
      // dies at start when it can't append to its log in $XDG_CACHE_HOME/protonfixes (seen 2026-11-17); Mesa's shader
      // and fontconfig's caches go there too.
      XDG_CACHE_HOME: sandboxCache(),
    });
    if (this.opts.nullAudio) {
      // ALSA with nothing but a null device: Wine finds a device, nothing is played (and no hardware is looked at).
      mkdirSync(this.opts.work, { recursive: true });
      const conf = join(resolve(this.opts.work), "asound-null.conf");
      writeFileSync(conf, NULL_ALSA_CONF);
      env.ALSA_CONFIG_PATH = conf;
    }
    return { bw, env, fdArgs };
  }

  /** Whether the memory cap can be set up; when not, one note (once) and the run is uncapped. */
  memoryScope() {
    const ok = this.deps?.memoryScope ? this.deps.memoryScope() : memoryScopeAvailable();
    if (!ok && !this.capNoted) {
      this.capNoted = true;
      process.stderr.write(`we-drive: no memory cap (needs Linux with systemd-run and a user session): the editor runs uncapped (--memory-max ${this.opts.memoryMax})\n`);
    }
    return ok;
  }

  /** Marks child.memoryKilled when the kernel kills a process of the child's scope for the cap (polled: the scope's
   *  counter is gone with the scope). */
  watchMemoryCap(child, unit) {
    const poll = () => {
      if (child.pid && oomKills(child.pid)) child.memoryKilled = true;
    };
    const t = setInterval(poll, 100);
    t.unref();
    child.on("exit", () => {
      poll();
      clearInterval(t);
      // The scope's counter is gone with the scope: its journal has the kernel's kill ("killed by the OOM killer").
      if (!child.memoryKilled && oomInJournal(unit)) child.memoryKilled = true;
      // What the scope still holds (the kernel killed one process: Wine's devices stay behind) goes with it.
      spawnSync("systemctl", ["--user", "kill", "--signal=SIGKILL", `${unit}.scope`], { stdio: "ignore", timeout: 10000 });
      // A scope the OOM killer ended stays listed as failed until reset.
      spawnSync("systemctl", ["--user", "reset-failed", `${unit}.scope`], { stdio: "ignore", timeout: 10000 });
    });
  }

  /** The error for an editor that exited during `what`; names the memory cap when that killed it. */
  exitedError(what) {
    const capped = !!this.editor?.memoryKilled;
    // The kernel killed one process of the scope: the prefix's wineserver and its devices may stay behind.
    if (capped && this.wineserver) this.killEditor();
    const cap = capped ? `: ${MEMORY_CAP_MESSAGE} (${this.opts.memoryMax})` : "";
    return new Error(`the editor exited${what}${cap} (see ${this.log})`);
  }

  spawnWine(program, args, verb = "run") {
    mkdirSync(this.opts.work, { recursive: true });
    mkdirSync(sandboxCache(), { recursive: true });
    const { bw, env, fdArgs } = this.sandboxed(program, args, verb);
    // One log per run: the first program of the session starts it afresh, the later ones (the editor after the
    // locale's reg, another map's editor) add to it.
    const out = openSync(this.log, this.logStarted ? "a" : "w");
    this.logStarted = true;
    const scopeOk = !!this.opts.memoryMax && this.memoryScope();
    const unit = `w3proj-we-${process.pid}-${(Session.scopeCount = (Session.scopeCount ?? 0) + 1)}`;
    const cmd = capCommand("bwrap", bw, this.opts.memoryMax, scopeOk, unit);
    const child = spawn(cmd.program, cmd.args, { cwd: join(farmDir(), "_retail_", "x86_64"), env, stdio: ["ignore", out, out, "pipe"], detached: true });
    closeSync(out);
    if (cmd.program === "systemd-run") this.watchMemoryCap(child, unit);
    // A spawn that fails (no bwrap, EAGAIN) is an "error" event: without a listener it would end we-drive on the spot,
    // past its cleanup. Marked on the child; the callers' waits see it as an exit.
    child.on("error", (e) => { child.spawnError = e; child.exited = true; });
    child.stdio[3].on("error", () => { /* bwrap gone before reading its arguments: its exit or error says why */ });
    child.stdio[3].end(fdArgs);
    return child;
  }

  /** Runs the prefix's wineserver with `args` ("-k" kills its processes, "-w" waits until they're gone), at most
   *  `ms`; a failure (the time up) is tolerated: what's left is reported by tests/wineservers.mjs. A Proton build
   *  without a wineserver is refused before the run starts (main). */
  wineserver(args, ms = 60000) {
    const bin = wineserverPath(this.proton.tool);
    if (!bin) return { error: new Error(`no wineserver in ${this.proton.tool}`) };
    try {
      return spawnSync(bin, args, { env: { ...process.env, WINEPREFIX: join(prefixDir(), "pfx") }, stdio: "ignore", timeout: ms });
    } catch (e) {
      return { error: e };
    }
  }

  /** Kills a program of the prefix that doesn't finish (the locale's reg): the prefix's processes, its process
   *  group, and waits (bounded) until they're gone. */
  killPrefix(child) {
    this.wineserver(["-k"], EXIT_WAIT_MS);
    if (child?.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
    this.wineserver(["-w"], EXIT_WAIT_MS);
  }

  /** The install's text locale in the prefix's registry, where the launcher would put it (else the editor
   *  falls back to the system's language, which the install may not have, and shows WESTRING_… names). */
  async ensureLocale() {
    const reg = join(prefixDir(), "pfx", "user.reg");
    const locale = textLocale(readFileSync(join(this.game, ".build.info"), "utf8"));
    const has = () => {
      if (!existsSync(reg)) return false;
      // user.reg writes the key as [Software\\Blizzard Entertainment\\Battle.net\\Launch Options\\W3] (doubled).
      const text = readFileSync(reg, "utf8"), key = String.raw`[Software\\Blizzard Entertainment\\Battle.net\\Launch Options\\W3]`;
      const at = text.indexOf(key);
      if (at < 0) return false;
      const end = text.indexOf("\n[", at + key.length);
      return text.slice(at, end < 0 ? undefined : end).includes(`"LOCALE"="${locale}"`);
    };
    if (has()) return;
    const child = this.spawnWine("reg", ["add", "HKCU\\Software\\Blizzard Entertainment\\Battle.net\\Launch Options\\W3", "/v", "LOCALE", "/t", "REG_SZ", "/d", locale, "/f"]);
    let code = null;
    child.on("exit", (c) => { code = c; child.exited = true; });
    child.on("error", (e) => { child.spawnError = e; child.exited = true; });
    // Bounded: it runs under the slot's lock, and a Wine that hangs (a stale wineserver) must not hold it forever.
    if (!(await waitExit(child, LOCALE_MS, this.clock))) {
      this.killPrefix(child);
      throw new Error(`couldn't set the editor's locale in the prefix: reg didn't finish within ${LOCALE_MS / 1000} s (killed; see ${this.log})`);
    }
    if (child.spawnError) throw new Error(`couldn't set the editor's locale in the prefix: ${child.spawnError.message}`);
    this.wineserver(["-w"], EXIT_WAIT_MS);
    if (code !== 0 || !has()) throw new Error(`couldn't set the editor's locale in the prefix (reg exited ${code}; see ${this.log})`);
  }

  /** The editor's preferences in the prefix, before each start: the keys we-drive needs set, the rest as the editor
   *  left it (a first start writes the whole file). */
  writePrefs() {
    const dir = join(prefixDir(), "pfx", "drive_c", "users", "steamuser", "Documents", "Warcraft III");
    const file = join(dir, "WorldEditPreferences.txt");
    mkdirSync(dir, { recursive: true });
    const before = existsSync(file) ? readFileSync(file, "utf8") : "";
    const after = withExtraPrefs(withEditorPrefs(before, this.opts.mode, this.opts.dayNight, !!this.opts.keepPrefs), this.opts.prefs ?? []);
    if (after !== before) writeFileSync(file, after);
  }

  /** An editor was started and hasn't exited. */
  running() {
    return !!this.editor && !this.editorExited;
  }

  /** Starts the editor, with a copy of `map` if given; `looks` are the run's --look cameras to put into the copy. */
  async start(map, looks = []) {
    if (this.editor) {
      // The editor before (closed or killed) must be gone: its exit event comes only when the event loop turns, and
      // its processes must not still hold the prefix when the next one starts.
      if (!(await waitExit(this.editor, EXIT_WAIT_MS, this.clock))) {
        if (!this.editorExited) throw new Error("the editor is still running: add --close before another --map");
        throw new Error(`the editor before didn't exit within ${EXIT_WAIT_MS / 1000} s of its close (see ${this.log})`);
      }
    }
    // A wineserver of the prefix still running now is a stale one (we-drive holds the slot's lock): a run before
    // that was killed past its cleanup (SIGKILL, OOM). The next Wine program would join it. Only this slot's: Wine
    // finds a prefix's server by the prefix folder (/tmp/.wine-<uid>/server-<dev>-<inode> of pfx), and WINEPREFIX is
    // this slot's (wineserver()), so another slot's editor and wineserver are never reached.
    this.wineserver(["-k"], EXIT_WAIT_MS);
    this.wineserver(["-w"], EXIT_WAIT_MS);
    // Another map after a --close: a run starts the editor once per --map, on the same display (we-compare.mjs).
    this.editor = null;
    this.editorExited = false;
    this.answered = [];
    this.clicked = new Map();
    this.copy = null;
    this.mapName = null;
    this.ready = false;
    this.menuClosed = new Map();
    this.menuTried = new Set();
    const exe = join(farmDir(), "_retail_", "x86_64", "World Editor.exe");
    const args = ["-launch"];
    if (map && this.opts.inPlace) {
      // we-launch.mjs: the map itself, as the app gives it to the editor (its save is what the app watches).
      if (looks.length) throw new Error("--look changes the map: not with a map opened in place");
      this.copy = resolve(map);
      args.push("-loadfile", winePath(this.copy));
      this.mapName = basename(map);
    } else if (map) {
      const dir = join(this.opts.work, "maps");
      mkdirSync(dir, { recursive: true });
      const copy = join(dir, basename(map));
      copyFileSync(map, copy);
      this.copy = copy;
      if (looks.length) ({ looks: this.looks, parks: this.parks } = addCamerasToMap(ensureCli(), copy, join(this.opts.work, "look-project"), looks));
      args.push("-loadfile", winePath(copy));
      this.mapName = basename(map);
    }
    await this.ensureLocale();
    this.writePrefs();
    this.startedAt = this.now();
    const child = this.spawnWine(exe, args, this.opts.editorVerb ?? "run");
    child.exited = false;
    this.editor = child;
    // Only this child's own exit counts: an editor before it may report its exit late (after this start), and must
    // not mark this one as exited.
    const gone = () => {
      child.exited = true;
      if (this.editor === child) this.editorExited = true;
    };
    child.on("exit", gone);
    // A spawn that failed never exits: its error ends the editor the same way (the steps then say it exited).
    child.on("error", gone);
    if (child.spawnError) gone();
  }

  /** The editor's windows. If one is the crash-report dialog, the editor and its prefix's processes (the reporter
   *  included) are killed without touching it and EditorCrashed is thrown. Every step reads windows through here. */
  windows(flags = []) {
    const all = this.x("windows", ...flags).windows;
    const crash = crashDialogs(all, programOfPid);
    if (crash.length) this.crashed(crash.map((w) => ({ title: w.title, class: w.class, program: programOfPid(w) })));
    const c = classify(all);
    // A module closed through its menu is gone for the editor, though its X window stays under the main window, until
    // its key shows it again (reshowModule).
    if (this.menuClosed.size) c.dialogs = c.dialogs.filter((d) => !this.menuClosed.has(d.id));
    return { ...c, all };
  }

  /** A pointer action (click, drag, move) of a step: the window list is read first, so a crash dialog that came up
   *  since the last step is found (and the editor killed) before anything could click into it. A click or the start
   *  of a drag inside the open File menu is refused (fileMenuClickProblem). */
  act(cmd, ...args) {
    const w = this.windows();
    if (cmd === "click" || cmd === "drag") {
      const problem = fileMenuClickProblem(args[0], w);
      if (problem) throw new Error(problem);
    }
    return this.x(cmd, ...args);
  }

  /**
   * Chooses a File menu item (a FILE_MENU_KEYS name): a click on the File title, then the item's underlined letter into
   * the open menu (no --window: the menu has the keyboard while it is open). Done when the menu has closed; a menu that
   * doesn't open, or stays open after the letter, is an error (the menu closed with Escape first).
   */
  async fileMenu(item) {
    const key = FILE_MENU_KEYS[item];
    if (!key) throw new Error(`no File menu letter for ${JSON.stringify(item)}`);
    const { main } = this.mainOrThrow();
    this.x("click", `${main.rect[0] + FILE_MENU.title.x},${main.rect[1] + FILE_MENU.title.y}`);
    let menu = null;
    for (let i = 0; i < 20 && !menu; i++) {
      await this.wait(150);
      menu = fileMenuWindow(this.windows().menus, main);
    }
    if (!menu) throw new Error(`the File menu didn't open (for ${item})`);
    await this.wait(200);
    this.x("key", key);
    for (let i = 0; i < 20; i++) {
      await this.wait(150);
      if (!fileMenuWindow(this.windows().menus, main)) return;
    }
    await this.closeMenu();
    throw new Error(`the File menu stayed open after "${key}" (${item})`);
  }

  /**
   * Closes a module window through its own File > Close Module (MENU_CLOSED_MODULES: the Sound Editor ignores every
   * other close): a click on its File title, Up in the open menu (no --window: the menu has the keyboard, and focusing
   * the window closes the menu), a picture of the menu to check that the last row is the one selected, then Return. A
   * menu that doesn't open, or another row selected, is closed again (Escape, its title) and reported, never chosen.
   * Returns null when the window went, else why not.
   */
  async closeModuleByMenu(d) {
    const title = { x: d.rect[0] + MODULE_FILE_TITLE.x, y: d.rect[1] + MODULE_FILE_TITLE.y };
    this.x("click", `${title.x},${title.y}`);
    let menu = null;
    for (let i = 0; i < 20 && !menu; i++) {
      await this.wait(150);
      menu = barMenus(this.windows()).find((m) => Math.abs(m.rect[0] - d.rect[0]) <= 8 && m.rect[1] > d.rect[1]) ?? null;
    }
    if (!menu) return `its File menu didn't open (clicked ${title.x},${title.y})`;
    await this.wait(200);
    this.x("key", "Up");
    await this.wait(300);
    const file = join(this.opts.work, "module-menu.png");
    this.shot(file, menu.rect);
    const row = highlightedRows(decodePng(readFileSync(file)));
    // Close Module's row: the last 22 px of the menu (its middle 11 px above the bottom; Test Map's is 37 px above).
    if (!row || (row.top + row.bottom) / 2 < menu.rect[3] - 22) {
      await this.closeMenu();
      return `Up didn't select File > Close Module, the menu's last row (selected: ${row ? `${row.top}-${row.bottom} of ${menu.rect[3]}` : "none"}); nothing chosen`;
    }
    this.x("key", "Return");
    const gone = async () => {
      for (let i = 0; i < 7; i++) {
        await this.wait(150);
        if (!this.windows().dialogs.some((w) => w.id === d.id)) return true;
      }
      return false;
    };
    if (await gone()) return null;
    // The editor closed the module (its menu bar takes no click after this, F5 shows it again), but its X window stays
    // mapped on top (seen 2026-12-02): without a window manager Wine doesn't restack the X windows when the editor
    // puts the main window first, and unmapped by hand the window never came back for F5. So the main window is raised
    // over it, as the editor's own order has it, and the window counts as closed (windows()) until its key shows it
    // again, when we-drive raises it (reshowModule; the editor doesn't, for the same reason).
    const { main } = this.mainOrThrow();
    this.x("focus", main.id);
    this.menuClosed.set(d.id, d.title);
    if (await gone()) return null;
    this.menuClosed.delete(d.id);
    return "it stayed after File > Close Module";
  }

  /** After a --key: the key that shows a module closed through its menu (MODULE_KEYS, F5 the Sound Editor) raises its
   *  X window over the main window again, where the editor shows it. Returns the title raised, or null. */
  reshowModule(key) {
    const title = MODULE_KEYS[key];
    if (!title) return null;
    for (const [id, t] of this.menuClosed) {
      if (t !== title) continue;
      this.menuClosed.delete(id);
      this.x("focus", id);
      return title;
    }
    return null;
  }

  /**
   * --close-modules: closes the module windows open now (the Sound Editor after F5, one the editor reopened): the
   * window's close first, File > Close Module for those that ignore it (MENU_CLOSED_MODULES). Returns the titles asked,
   * those closed through the menu, and those still open (the Trigger Editor ignores its close: the next --map restarts
   * the editor for it), with why.
   */
  async closeModules() {
    const mods = this.windows().dialogs.filter((d) => isReopenedModule(d.title));
    // Not the window's close for the Sound Editor: after it the window stays and its menu bar takes no click any more
    // (measured 2026-12-02), so its File > Close Module is chosen straight away.
    const asked = mods.filter((d) => !MENU_CLOSED_MODULES.has(d.title));
    for (const d of asked) this.x("close", d.id);
    if (asked.length) await this.wait(1000);
    const byMenu = [], stayed = [];
    for (const d of mods) {
      if (!this.windows().dialogs.some((w) => w.id === d.id)) continue;
      const why = MENU_CLOSED_MODULES.has(d.title) ? await this.closeModuleByMenu(d) : "it ignores the close";
      if (why === null) byMenu.push(d.title);
      else stayed.push({ title: d.title, why });
    }
    return { closed: mods.map((d) => d.title), ...(byMenu.length ? { byMenu } : {}), ...(stayed.length ? { stayed: stayed.map((s) => s.title), why: stayed.map((s) => `${s.title}: ${s.why}`) } : {}) };
  }

  /** --sleep: waits `ms`, reading the window list every second meanwhile once an editor was started, so a crash
   *  dialog is handled when it comes (EditorCrashed) rather than at the next step. */
  async sleepWatching(ms) {
    for (const end = this.now() + ms; ;) {
      const left = end - this.now();
      if (left <= 0) return;
      await this.wait(Math.min(1000, left));
      if (this.editor) this.windows();
    }
  }

  /** Waits until the editor is quiet (we-idle.mjs): the window set and the pictures of the palettes, dialogs and menus unchanged for 400 ms, at
   *  least `minMs`, at most `timeoutMs`, then an error naming `what`. A crash dialog on the way is handled by
   *  windows() as everywhere. */
  idle(what, opts = {}) {
    return waitQuiet({
      what, clock: this.clock, timeoutMs: (this.opts.timeout ?? 300) * 1000, ...opts,
      sample: () => {
        // One helper call: the window list with a hash of each window's picture (not the main window's: its terrain
        // view redraws all the time, measured 52 changes a second in SD with the day fixed).
        const w = this.windows(["--pics"]);
        const key = [w.main, ...w.palettes, ...w.dialogs, ...w.menus].filter(Boolean).map((x) => `${x.title}@${x.rect.join(",")}`).join(" | ");
        return { key, pic: w.all.map((x) => x.md5 ?? "").join(" "), ready: opts.window ? [...w.dialogs, ...w.palettes].some((x) => x.title.includes(opts.window)) : true };
      },
    });
  }

  /** The crash dialog was seen: a picture of the screen (read from the X server, nothing sent to the dialog), then the
   *  editor is killed and EditorCrashed thrown. */
  crashed(dialogs) {
    let screen;
    try { screen = this.dialogShot("crash"); } catch { /* the picture is a bonus; the kill isn't */ }
    this.killEditor();
    this.crash = dialogs;
    throw new EditorCrashed(dialogs, screen);
  }

  prefixPath() {
    return join(prefixDir(), "pfx");
  }

  ownPrefixProcesses() {
    const ignorePids = new Set([process.pid]);
    if (this.xvfb?.pid) ignorePids.add(this.xvfb.pid);
    return prefixProcesses(this.prefixPath(), this.procRoot, { ignorePids });
  }

  /** Kills any remaining processes belonging strictly to this slot's prefix (never another slot's, the user's,
   *  we-drive itself, or its Xvfb even if WINEPREFIX was inherited). */
  killPrefixStragglers(procs = this.ownPrefixProcesses()) {
    for (const { pid } of procs) {
      if (pid === process.pid || pid === this.xvfb?.pid) continue;
      try { this.killPid(pid, "SIGKILL"); } catch { /* gone */ }
    }
  }

  /** Ends an idle wineserver of this slot's prefix when only Wine's own services remain (proton.rs `end_idle_server`). */
  endIdleServer() {
    if (!onlyWineServicesLeft(this.ownPrefixProcesses())) return false;
    this.wineserver(["-k"], EXIT_WAIT_MS);
    this.wineserver(["-w"], EXIT_WAIT_MS);
    const still = this.ownPrefixProcesses();
    if (onlyWineServicesLeft(still)) this.killPrefixStragglers(still);
    return true;
  }

  /** Ends any process still belonging strictly to this slot's prefix after `wineserver -k` in `stop()`. */
  cleanupPrefix() {
    if (!this.ownPrefixProcesses().length) return false;
    this.wineserver(["-w"], EXIT_WAIT_MS);
    this.killPrefixStragglers();
    return true;
  }

  /** Kills everything the editor started (its crash reporter too) instead of answering anything, and waits (bounded)
   *  until the prefix's processes are gone, so a next start doesn't meet a dying wineserver or the old editor writing
   *  its preferences. Synchronous (a crash is handled inside windows()); start() awaits the child's exit event. */
  killEditor() {
    this.wineserver(["-k"], EXIT_WAIT_MS);
    if (this.editor?.pid) try { process.kill(-this.editor.pid, "SIGKILL"); } catch { /* gone */ }
    this.wineserver(["-w"], EXIT_WAIT_MS);
    this.killPrefixStragglers();
    this.editorExited = true;
    this.ready = false;
  }

  viewRect(main) {
    const [x, y, w, h] = main.rect;
    return [x + VIEW_INSET.x, y + VIEW_INSET.y, w - VIEW_INSET.w, h - VIEW_INSET.h];
  }

  shot(file, rect) {
    mkdirSync(dirname(resolve(file)), { recursive: true });
    return this.x("shot", resolve(file), ...(rect ? ["--rect", rect.join(",")] : []));
  }

  /** Answers the dialogs we-drive knows (the first start's welcome); returns the ones it doesn't. */
  answerKnown(dialogs, main = null) {
    const rest = [];
    this.clicked ??= new Map();
    for (const d of dialogs) {
      // The welcome asks to accept Blizzard's terms. The user accepted them in their own install, which the farm is made
      // from, and said on 2026-11-08 that we-drive may accept them in its own prefix. W3PROJ_WE_ACCEPT_TERMS=0 makes it
      // report the dialog instead, like any dialog we-drive doesn't know.
      if (d.title === WELCOME.title && process.env.W3PROJ_WE_ACCEPT_TERMS !== "0") {
        // Once, then again only if it's still there 15 s later (it stays until the editor has loaded the map).
        if (this.now() - (this.clicked.get(d.id) ?? 0) > 15000) {
          this.x("click", `${d.rect[0] + WELCOME.button.x},${d.rect[1] + WELCOME.button.y}`);
          this.clicked.set(d.id, this.now());
          this.answered = [...(this.answered ?? []), d.title];
        }
      } else if (MENU_CLOSED_MODULES.has(d.title) && !this.menuTried?.has(d.id)) {
        // The Sound Editor: no window close (after one its menu takes no click), waitReady closes it through its own
        // File > Close Module once the map is up.
        continue;
      } else if (isReopenedModule(d.title)) {
        // A module window the editor opens again because a run before closed the editor with it open (the farm's
        // prefix is shared): closed, and again every 3 s while it stays (a close that comes before the editor has
        // drawn it is lost), so the map's view is what's shown. waitReady counts it as not ready.
        if (this.now() - (this.clicked.get(d.id) ?? -Infinity) > MODULE_RECLOSE_MS) {
          this.x("close", d.id);
          // A module the editor restored at its start (the Trigger or the Object Editor, the one that was open when a
          // run before ended) may ignore the close for as long as the editor runs: then the main window is raised over
          // it, which uncovers the view (checked 2026-11-17: the window stays mapped under the raised main window).
          if (main) this.x("focus", main.id);
          if (!this.clicked.has(d.id)) this.answered = [...(this.answered ?? []), d.title];
          this.clicked.set(d.id, this.now());
        }
      } else rest.push(d);
    }
    return rest;
  }

  dialogShot(name) {
    const file = join(this.opts.work, `dialog-${name}-${this.now()}.png`);
    this.shot(file);
    return file;
  }

  /**
   * What a dialog says, for a report: Ctrl+C into it (a message box puts its title, text and buttons on the clipboard;
   * in another dialog it copies a selection at most, and presses nothing), then the clipboard read (messageBoxText).
   * Only a text naming the dialog's title counts (else the clipboard held something older). null when there is none.
   */
  dialogText(d) {
    try {
      const r = this.x("key", "--window", d.id, "ctrl+c");
      if (r?.pressed === false) return null;
      mkdirSync(this.opts.work, { recursive: true });
      const file = join(this.opts.work, `dialog-text-${this.now()}.txt`);
      const got = this.x("clipboard", file);
      if (!got?.bytes) return null;
      const text = messageBoxText(readFileSync(file, "utf8"));
      rmSync(file, { force: true });
      if (!text || (d.title && text.title !== d.title && !text.text.includes(d.title))) return null;
      return text.buttons ? { text: text.text, buttons: text.buttons } : { text: text.text };
    } catch {
      return null;
    }
  }

  /** The dialogs of a report ({ title, rect }), each with what it says when that can be read (dialogText). */
  describeDialogs(dialogs) {
    return dialogs.map((d) => ({ title: d.title, rect: d.rect, ...(this.dialogText(d) ?? {}) }));
  }

  /**
   * Opens `map` in the running editor, as File > Open: Ctrl+O shows the editor's own "Open Document" list (no file name
   * box: its Directory field is read-only and Browse is a folder tree), which lists the prefix's Documents/Warcraft III/Maps.
   * So a copy of the map goes there under a name of its own (the copies of earlier opens are removed first: the new one is the
   * list's only row), its row is clicked and OK pressed. A "Save changes?" question about the map before (a "Warning") is
   * answered "No": --save before --open keeps that map's changes. Returns when the editor has begun to load the map
   * (its loading window, a new title, or 8 s after the list closed); --wait-ready waits for the rest. Throws when the
   * list doesn't open or another dialog stays: --map then restarts the editor instead.
   */
  async openMap(map, looks = []) {
    if (!this.editor || this.editorExited) throw new Error("the editor isn't running");
    this.opens = (this.opens ?? 0) + 1;
    const dir = openMapsDir();
    mkdirSync(dir, { recursive: true });
    // The editor's save leaves a folder beside a copy ("we-open-3-input.w3xTemp"): removed too (rm without recursive
    // refused it with EISDIR, and every open of the run fell back to a restart).
    for (const f of readdirSync(dir)) if (/^we-open-/.test(f)) rmSync(join(dir, f), { recursive: true, force: true });
    const copy = join(dir, openCopyName(this.opens, map));
    copyFileSync(map, copy);
    const withLooks = looks.length ? addCamerasToMap(ensureCli(), copy, join(this.opts.work, "look-project"), looks) : null;
    const { main } = this.mainOrThrow();
    const beforeTitle = main.title;
    const before = new Set(this.windows().dialogs.map((d) => d.id));
    this.x("key", "--window", main.id, "ctrl+o");
    const answered = [], asked = new Set();
    let dialog = null;
    for (const end = this.now() + 20000; !dialog && this.now() < end;) {
      await this.wait(250);
      if (this.editorExited) throw this.exitedError("");
      const fresh = this.windows().dialogs.filter((d) => !before.has(d.id));
      dialog = fresh.find((d) => d.title === OPEN_DIALOG) ?? null;
      const r = openQuestion(fresh.filter((d) => d !== dialog), false);
      if (r.answer && !asked.has(r.answer.dialog.id)) {
        this.x("key", "--window", r.answer.dialog.id, r.answer.key);
        asked.add(r.answer.dialog.id);
        answered.push(r.answer.dialog.title);
      } else if (r.error) throw new Error(`Ctrl+O met a dialog: "${r.error.title}"`);
    }
    if (!dialog) throw new Error(`no "${OPEN_DIALOG}" list opened for Ctrl+O`);
    await this.wait(500);
    const at = (p) => `${dialog.rect[0] + p.x},${dialog.rect[1] + p.y}`;
    this.x("click", at(OPEN_LIST.row));
    await this.wait(300);
    this.x("click", at(OPEN_LIST.ok));
    let loading = false, closedAt = 0;
    for (const end = this.now() + 40000; this.now() < end;) {
      await this.wait(250);
      if (this.editorExited) throw this.exitedError(" while opening");
      const w = this.windows();
      if (w.dialogs.some((d) => d.title === PROGRESS_TITLE)) loading = true;
      const r = openQuestion(w.dialogs.filter((d) => d.id !== dialog.id), false);
      if (r.answer && !asked.has(r.answer.dialog.id)) {
        this.x("key", "--window", r.answer.dialog.id, r.answer.key);
        asked.add(r.answer.dialog.id);
        answered.push(r.answer.dialog.title);
        continue;
      }
      if (r.error || r.answer) throw new Error(`the open met a dialog: "${(r.error ?? r.answer.dialog).title}"`);
      if (w.dialogs.some((d) => d.id === dialog.id)) continue;
      closedAt ||= this.now();
      if (loading || (w.main && w.main.title !== beforeTitle) || this.now() - closedAt > 8000) {
        this.copy = copy;
        this.mapName = basename(copy);
        this.answered = answered;
        this.startedAt = this.now();
        this.ready = false;
        if (withLooks) ({ looks: this.looks, parks: this.parks } = withLooks);
        return { answered, loading, copy };
      }
    }
    throw new Error(`the "${OPEN_DIALOG}" list stayed open`);
  }

  async waitReady() {
    if (!this.editor) throw new Error("the editor isn't running: add --map or --start first");
    const deadline = this.now() + this.opts.timeout * 1000;
    let readySince = 0, dialogSince = 0, mainAt = null, progressPolls = 0, moduleSince = 0;
    for (;;) {
      if (this.editorExited) throw this.exitedError(" while starting");
      const { main, dialogs, palettes } = this.windows();
      if (main && !mainAt) mainAt = this.now() - this.startedAt;
      const unknown = this.answerKnown(dialogs, main);
      // A Sound Editor the editor opened again (a run before left it open, --keep-prefs' Visible UI Elements): closed
      // through its File > Close Module once the map's name is in the title (once; failing that, as any module below).
      const byMenu = main && (!this.mapName || main.title.includes(this.mapName)) ? dialogs.find((d) => MENU_CLOSED_MODULES.has(d.title) && !this.menuTried.has(d.id)) : null;
      if (byMenu) {
        this.menuTried.add(byMenu.id);
        const why = await this.closeModuleByMenu(byMenu);
        this.answered = [...(this.answered ?? []), why === null ? `${byMenu.title} (File > Close Module)` : byMenu.title];
        continue;
      }
      if (dialogs.some((d) => isReopenedModule(d.title))) moduleSince ||= this.now();
      else moduleSince = 0;
      // A loading window (no title, or "Progress") comes and goes while the map loads; a titled dialog that stays is
      // a question. While one is open the map isn't ready (below), so a long load waits up to the timeout.
      const questions = questionDialogs(unknown);
      // How long the loading window was seen (polls of 0.5 s and more), for the report.
      if (unknown.some((d) => d.title === PROGRESS_TITLE)) progressPolls++;
      if (questions.length) {
        dialogSince ||= this.now();
        if (this.now() - dialogSince > 3000) {
          return { ready: false, dialogs: questions.map((d) => ({ title: d.title, rect: d.rect })), screen: this.dialogShot("wait") };
        }
      } else dialogSince = 0;
      // The map's own name in the title: right after an open the title still names the map before.
      const titled = main && (!this.mapName || (main.title.includes("[") && main.title.includes(this.mapName)));
      let drawn = false;
      // A module window the editor opened again covers the view (a grey picture that isn't black): not ready until
      // it's gone (answerKnown closes it, again every few seconds).
      // One that ignores the close (MODULE_STUCK_MS) is under the raised main window: the picture says whether it still covers.
      const moduleStuck = moduleSince > 0 && this.now() - moduleSince > MODULE_STUCK_MS;
      if (titled && !unknown.length && (moduleSince === 0 || moduleStuck)) {
        // The middle of the view (counting the whole of it in Python takes seconds).
        const [vx, vy, vw, vh] = this.viewRect(main);
        const s = this.x("stats", "--rect", [vx + Math.round(vw / 2) - 150, vy + Math.round(vh / 2) - 100, 300, 200].join(","));
        // Black until the view has drawn (dark ground, like Lordaeron's grass at night, isn't black).
        drawn = s.blackPixels < s.pixels * 0.5 && !(moduleStuck && s.mean.every((c) => c >= 235));
      }
      if (drawn) {
        readySince ||= this.now();
        if (this.now() - readySince > 3000) {
          // --expect-layout: a main window or palette elsewhere than where the clicks were measured stops the run.
          if (this.opts.expectLayout) {
            const layout = layoutProblem(main, palettes);
            if (layout) return { ready: false, layout, main: main.rect, palettes: palettes.map((p) => ({ title: p.title, rect: p.rect })), screen: this.dialogShot("layout") };
          }
          // A reopened module that ignored every close (the Trigger Editor, with --keep-prefs' Visible UI Elements) is
          // still open behind the main window: said, as it takes keys and changes the save (mapAction's comment).
          const modulesLeft = dialogs.filter((d) => isReopenedModule(d.title)).map((d) => d.title);
          this.ready = true;
          return { ready: true, title: main.title, mainWindowMs: mainAt, readyMs: this.now() - this.startedAt, view: this.viewRect(main), answered: this.answered ?? [], progressPolls, render: this.renderInfo(main), ...(modulesLeft.length ? { modulesLeft } : {}) };
        }
      } else readySince = 0;
      if (this.now() > deadline) {
        return { ready: false, timeout: this.opts.timeout, title: main?.title ?? null, dialogs: unknown.map((d) => ({ title: d.title, rect: d.rect })), screen: this.dialogShot("timeout") };
      }
      await this.wait(500);
    }
  }

  /**
   * Saves the map (File > Save, Ctrl+S) and copies what the editor wrote to `dest`. The "Reminder" box (a map still
   * named "Just another Warcraft III map") is answered with Return. Done when the map's copy has changed, no dialog is
   * open and the file stood still for 2 s; another dialog is reported with a picture of the screen, not answered.
   */
  async save(dest, { shadows = false } = {}) {
    if (!this.copy) throw new Error("--save needs --map before it (the editor saves over we-drive's copy of the map)");
    const { main } = this.mainOrThrow();
    const stamp = () => { try { const s = statSync(this.copy); return `${s.mtimeMs}:${s.size}`; } catch { return null; } };
    const before = stamp();
    if (shadows) {
      // --save-shadows: File > Calculate Shadows and Save Map, by its letter.
      await this.fileMenu("Calculate Shadows and Save Map");
    } else this.x("key", "--window", main.id, "ctrl+s");
    // waitedFor: the windows the save waited out (the "Progress" window, an untitled one), for the step's line.
    const deadline = this.now() + this.opts.timeout * 1000, answered = [], asked = new Map(), waitedFor = new Set(), texts = new Map();
    let last = before, stillSince = 0, idleSince = this.now();
    // How the file grew: each change of its time or size seen (every 500 ms), ms after the key and the size then, and
    // whether it was a whole MPQ at that moment (what a watcher of the file, Studio's World Editor sync, would read).
    const t0 = this.now(), writes = [];
    while (this.now() < deadline) {
      await this.wait(500);
      if (this.editorExited) throw this.exitedError(" while saving");
      const { dialogs } = this.windows();
      // A module window the run opened itself (the Sound Editor, F5) stays beside the map: not a question.
      const questions = questionDialogs(dialogs).filter((d) => !isReopenedModule(d.title));
      // The dialogs the save knows (saveAnswer: the default-name "Reminder", the melee notice by its text) and those
      // --save-accept names: answered with Return, once per dialog (a dialog still there 10 s after its Return didn't
      // take it and is reported). What a dialog says is read once it can be (dialogText; a box that hasn't taken the
      // Ctrl+C yet is tried again, at most SAVE_TEXT_TRIES times, then reported as unknown).
      const fresh = questions.filter((d) => !asked.has(d.id));
      for (const d of fresh) {
        const t = texts.get(d.id);
        if (!t?.text && (t?.tries ?? 0) < SAVE_TEXT_TRIES && saveAnswer(d.title, null, this.opts.saveAccept) === null) {
          texts.set(d.id, { tries: (t?.tries ?? 0) + 1, ...(this.dialogText(d) ?? {}) });
        }
      }
      const answer = fresh.find((d) => saveAnswer(d.title, texts.get(d.id)?.text ?? null, this.opts.saveAccept) !== null);
      if (answer) {
        this.x("key", "--window", answer.id, "Return");
        asked.set(answer.id, this.now());
        answered.push(answer.title);
        stillSince = 0;
        idleSince = this.now();
        continue;
      }
      const stuck = questions.filter((d) => (asked.has(d.id) ? this.now() - asked.get(d.id) > 10000 : !!texts.get(d.id)?.text || (texts.get(d.id)?.tries ?? 0) >= SAVE_TEXT_TRIES));
      if (stuck.length) {
        const screen = this.dialogShot("save");
        const dialogs = stuck.map((d) => { const { text, buttons } = texts.get(d.id) ?? {}; return { title: d.title, rect: d.rect, ...(text ? { text } : {}), ...(buttons ? { buttons } : {}) }; });
        const said = dialogs.map((d) => `"${d.title || "(untitled)"}"${d.text ? `: ${d.text}` : ""}`).join("; ");
        return { saved: false, error: `the save met a dialog it doesn't answer: ${said}`, dialogs, answered, screen };
      }
      if (fresh.length) { idleSince = this.now(); stillSince = 0; continue; }
      const now = stamp();
      if (now !== last) {
        last = now;
        stillSince = 0;
        idleSince = this.now();
        if (now !== null && writes.length < 200) writes.push({ ms: this.now() - t0, size: Number(now.split(":")[1]), whole: fileIsWholeMpq(this.copy) });
        continue;
      }
      // Any window besides the main one and the run's modules (a question being answered, the "Progress" window, an
      // untitled one) means the editor is still at it: the file standing still meanwhile doesn't make it done.
      const busy = dialogs.filter((d) => !isReopenedModule(d.title));
      for (const d of busy) waitedFor.add(d.title || "(untitled)");
      if (busy.length) { idleSince = this.now(); stillSince = 0; continue; }
      if (now === before && this.now() - idleSince > SAVE_IDLE_MS) {
        return { saved: false, error: `the editor wrote nothing in ${SAVE_IDLE_MS / 1000} s without a dialog open (a refused or no-op save)`, answered, screen: this.dialogShot("save") };
      }
      if (now !== before && now !== null) {
        stillSince ||= this.now();
        if (this.now() - stillSince >= 2000) {
          // A file that stands still but isn't a whole archive yet is waited for a while, then reported.
          if (!fileIsWholeMpq(this.copy)) {
            if (this.now() - stillSince < SAVE_NOT_MPQ_MS) continue;
            return { saved: false, error: `what the editor wrote stood still for ${SAVE_NOT_MPQ_MS / 1000} s and isn't a whole MPQ archive`, answered, screen: this.dialogShot("save") };
          }
          mkdirSync(dirname(resolve(dest)), { recursive: true });
          copyFileSync(this.copy, resolve(dest));
          return { saved: true, file: resolve(dest), bytes: statSync(this.copy).size, answered, waitedFor: [...waitedFor], writes };
        }
      }
    }
    return { saved: false, timeout: this.opts.timeout, screen: this.dialogShot("save") };
  }

  /**
   * File > Export Minimap… with the dialog's defaults: Image File names a file in the work folder (typed into the
   * "Save As" box), OK writes it, and the TGA is copied to `dest`. Done when the file stood still for 2 s and the
   * dialog has closed; another dialog is reported with a picture of the screen, not answered.
   */
  async exportMinimap(dest, options = null) {
    const waitFor = async (title) => {
      for (let i = 0; i < 40; i++) {
        await this.wait(250);
        const d = this.windows().dialogs.find((w) => w.title === title);
        if (d) return d;
      }
      return null;
    };
    const at = (rect, p) => `${rect[0] + p.x},${rect[1] + p.y}`;
    await this.fileMenu("Export Minimap");
    const dialog = await waitFor("Export Minimap");
    if (!dialog) return { exported: false, error: "the Export Minimap dialog didn't open", screen: this.dialogShot("export") };
    this.x("click", at(dialog.rect, EXPORT_MINIMAP.imageFile));
    const saveAs = await waitFor("Save As");
    if (!saveAs) return { exported: false, error: "the Save As box didn't open", screen: this.dialogShot("export") };
    const file = join(resolve(this.opts.work), `minimap-${this.now()}.tga`);
    await this.wait(300);
    this.x("type", "--window", saveAs.id, winePath(file));
    this.x("key", "--window", saveAs.id, "Return");
    for (let i = 0; i < 20 && this.windows().dialogs.some((w) => w.title === "Save As"); i++) await this.wait(250);
    // --export-options: the boxes that differ from the dialog's defaults, then a picture of the dialog to check them by.
    let optionsShot = null;
    if (options) {
      for (const [x, y] of exportBoxClicks(options)) { this.x("click", at(dialog.rect, { x, y })); await this.wait(250); }
      optionsShot = this.dialogShot("export-options");
    }
    this.x("click", at(dialog.rect, EXPORT_MINIMAP.ok));
    const deadline = this.now() + this.opts.timeout * 1000;
    let last = null, stillSince = 0;
    while (this.now() < deadline) {
      await this.wait(500);
      if (this.editorExited) throw this.exitedError(" while exporting");
      const others = questionDialogs(this.windows().dialogs).filter((d) => d.title !== "Export Minimap");
      if (others.length) return { exported: false, dialogs: others.map((d) => ({ title: d.title, rect: d.rect })), screen: this.dialogShot("export") };
      let now = null;
      try { const s = statSync(file); now = `${s.mtimeMs}:${s.size}`; } catch { /* not yet */ }
      if (now !== last) { last = now; stillSince = 0; continue; }
      if (now && !this.windows().dialogs.some((d) => d.title === "Export Minimap")) {
        stillSince ||= this.now();
        if (this.now() - stillSince >= 2000) {
          mkdirSync(dirname(resolve(dest)), { recursive: true });
          copyFileSync(file, resolve(dest));
          const bytes = statSync(file).size;
          // The work folder's TGA was only the editor's place to write: it doesn't pile up over runs.
          rmSync(file, { force: true });
          return { exported: true, file: resolve(dest), bytes, ...(optionsShot ? { optionsShot } : {}) };
        }
      }
    }
    return { exported: false, timeout: this.opts.timeout, screen: this.dialogShot("export") };
  }

  mainOrThrow() {
    const w = this.windows();
    if (!w.main) throw new Error("no main window of the editor");
    return w;
  }

  /** Opens the View menu; returns its window. */
  async openViewMenu() {
    const { main } = this.mainOrThrow();
    this.x("click", `${main.rect[0] + VIEW_MENU.x},${main.rect[1] + VIEW_MENU.y}`);
    let menu = null;
    for (let i = 0; i < 20 && !menu; i++) {
      await this.wait(150);
      menu = this.windows().menus.find((m) => m.rect[3] > 300) ?? null;
    }
    if (!menu) throw new Error("the View menu didn't open");
    await this.wait(200);
    return menu;
  }

  /** Closes the open menu: Escape twice (the first closes the drop-down, the second leaves the menu bar: one alone left
   *  it active, and the main window then ignored its close), then a click on the title of any menu still open (the way
   *  that closes it for sure, menuTitlePoint). Returns how ("escape", "title", or "stayed" when one is still listed). */
  async closeMenu() {
    this.x("key", "Escape");
    this.x("key", "Escape");
    await this.wait(200);
    let menus = barMenus(this.windows());
    if (!menus.length) return "escape";
    for (let i = 0; i < 2 && menus.length; i++) {
      this.x("click", menuTitlePoint(menus[0]));
      await this.wait(300);
      menus = barMenus(this.windows());
    }
    return menus.length ? "stayed" : "title";
  }

  /** Opens the Advanced menu; returns its window (the drop-down under its title). */
  async openAdvancedMenu() {
    const { main } = this.mainOrThrow();
    const x = main.rect[0] + ADVANCED_MENU.x;
    this.x("click", `${x},${main.rect[1] + ADVANCED_MENU.y}`);
    let menu = null;
    for (let i = 0; i < 20 && !menu; i++) {
      await this.wait(150);
      menu = barMenus(this.windows()).find((m) => m.rect[0] <= x && m.rect[0] >= x - 40 && m.rect[3] > 300) ?? null;
    }
    if (!menu) throw new Error("the Advanced menu didn't open");
    await this.wait(200);
    return menu;
  }

  /** The Advanced menu's switches and their check marks (a picture of its check-mark column, as the View menu's). */
  async advancedMenu() {
    const menu = await this.openAdvancedMenu();
    const file = join(this.opts.work, "advanced-menu-checks.png");
    try {
      this.shot(file, [menu.rect[0] + VIEW_CHECK.x, menu.rect[1], VIEW_CHECK.w, menu.rect[3]]);
      return viewChecks(decodePng(readFileSync(file)), ADVANCED_ITEMS);
    } finally {
      await this.closeMenu();
    }
  }

  /**
   * --advanced NAME=on|off|status: an Advanced menu switch (Enforce Water Height Limits, Reset Fixed Object Heights, …)
   * read from its check mark, and set by clicking its item when it differs (read again after). A spec that relies on a
   * switch's state says so with it, instead of a blind Ctrl+Shift+… that toggles from whatever the state was.
   */
  async advancedItem(name, want) {
    if (!["on", "off", "status"].includes(want)) throw new Error("--advanced wants NAME=on, NAME=off or NAME=status");
    const spec = ADVANCED_ITEMS.find((v) => v.item.toLowerCase() === name.toLowerCase());
    if (!spec) throw new Error(`no Advanced menu switch "${name}" (${ADVANCED_ITEMS.map((v) => v.item).join(", ")})`);
    const state = async () => (await this.advancedMenu()).find((v) => v.item === spec.item).checked;
    const was = await state();
    let on = was, clicks = 0;
    while (want !== "status" && on !== (want === "on")) {
      if (clicks >= 2) throw new Error(`Advanced > ${spec.item} is still ${on ? "on" : "off"} after clicking it ${clicks} times`);
      const menu = await this.openAdvancedMenu();
      this.x("click", `${menu.rect[0] + 60},${menu.rect[1] + spec.y}`);
      clicks++;
      await this.wait(300);
      on = await state();
    }
    return { item: spec.item, state: on ? "on" : "off", was: was ? "on" : "off", clicks };
  }

  /** The View menu's items and their check marks (from a picture of its check-mark column). */
  async viewMenu() {
    const menu = await this.openViewMenu();
    const file = join(this.opts.work, "view-menu-checks.png");
    try {
      this.shot(file, [menu.rect[0] + VIEW_CHECK.x, menu.rect[1], VIEW_CHECK.w, menu.rect[3]]);
      return viewChecks(decodePng(readFileSync(file)));
    } finally {
      await this.closeMenu();
    }
  }

  /** Sets a View menu item on or off by clicking it in the menu (checked again afterwards); "status" only reads. */
  async viewItem(name, want) {
    if (!["on", "off", "status"].includes(want)) throw new Error("--view wants NAME=on, NAME=off or NAME=status");
    const spec = VIEW_ITEMS.find((v) => v.item.toLowerCase() === name.toLowerCase());
    if (!spec) throw new Error(`no View menu item "${name}" (${VIEW_ITEMS.map((v) => v.item).join(", ")})`);
    const state = async () => (await this.viewMenu()).find((v) => v.item === spec.item).checked;
    let on = await state(), clicks = 0;
    while (want !== "status" && on !== (want === "on")) {
      if (clicks >= 2) throw new Error(`View > ${spec.item} is still ${on ? "on" : "off"} after clicking it ${clicks} times`);
      const menu = await this.openViewMenu();
      this.x("click", `${menu.rect[0] + 60},${menu.rect[1] + spec.y}`);
      clicks++;
      // Until the view has drawn the change: two pictures of it a frame apart the same (about 2 frames a second in
      // HD, 14 in SD), at most 10 s; then the menu is read again.
      const { main } = this.mainOrThrow();
      const hd = this.opts.mode !== "sd";
      await this.wait(300);
      this.x("settle", "--rect", this.viewRect(main).join(","), "--interval", hd ? 1000 : 200, "--timeout", 10000);
      on = await state();
    }
    return { item: spec.item, state: on ? "on" : "off", clicks };
  }

  /** Lock to Game View Settings, from the View menu's check mark. */
  async gameViewState() {
    const item = (await this.viewMenu()).find((v) => v.item === "Lock to Game View Settings");
    return { on: item.checked, checkDarkPixels: item.dark };
  }

  async gameView(want) {
    if (!["on", "off", "status"].includes(want)) throw new Error("--game-view wants on, off or status");
    let st = await this.gameViewState();
    const presses = [];
    while (want !== "status" && st.on !== (want === "on")) {
      if (presses.length >= 3) throw new Error(`game view is still ${st.on ? "on" : "off"} after pressing V ${presses.length} times`);
      this.x("key", "v");
      await this.wait(500);
      st = await this.gameViewState();
      presses.push(st.on ? "on" : "off");
    }
    // The user's test: "Game View Settings" in pinkish red in the view's top-right corner.
    const { main } = this.windows();
    const [vx, vy, vw] = this.viewRect(main);
    const corner = this.x("stats", "--rect", [vx + vw - 260, vy, 260, 40].join(","));
    return { gameView: st.on ? "on" : "off", pressedV: presses.length, checkDarkPixels: st.checkDarkPixels, cornerRedPixels: corner.redPixels };
  }

  /** Shows the camera of look `i` (row i of the camera palette): camera layer, its row, View Selected Camera. */
  async look(i) {
    const look = this.looks?.[i];
    if (!look) throw new Error(`no camera for look ${i + 1} in the map (was it started with --map?)`);
    const { main } = this.mainOrThrow();
    this.x("key", "--window", main.id, "m");
    await this.wait(500);
    const palette = this.windows().palettes.find((p) => p.rect[0] > main.rect[0] + main.rect[2] / 2);
    if (!palette) throw new Error("no tool palette right of the main window");
    const [px, py] = palette.rect;
    const row = (r) => this.x("click", `${px + CAMERA_PALETTE.row.x},${py + CAMERA_PALETTE.row.y + r * CAMERA_PALETTE.rowHeight}`);
    row(i);
    await this.wait(300);
    this.x("click", `${px + CAMERA_PALETTE.view.x},${py + CAMERA_PALETTE.view.y}`);
    // The selected camera's circle is in the middle of the picture: selecting the parking camera farther away (only
    // selected, not viewed) moves it out.
    let parked = null;
    if (this.parks?.length) {
      await this.wait(300);
      parked = fartherPark(look, this.parks);
      row(this.looks.length + parked);
    }
    // The view draws about 14 frames a second in SD and 2 in HD: after a first wait, until two pictures of the view in
    // a row (a frame's time apart) are the same but for LOOK_STILL of their pixels, twice (a start location's marker
    // turns all the time), at most 10 s (a turning day never stands still).
    const hd = this.opts.mode !== "sd";
    await this.wait(hd ? 1000 : 300);
    const still = this.x("settle", "--rect", this.viewRect(main).join(","), "--interval", hd ? 1000 : 200, "--timeout", 10000, "--still", LOOK_STILL);
    let studio = null;
    try { studio = studioCamera(look); } catch { /* not fitted for this angle or field of view */ }
    const camera = studio && Object.entries(studio).map(([k, v]) => `${k}=${v}`).join(",");
    const selected = parked === null ? null : [this.parks[parked].x, this.parks[parked].y];
    return { row: i, look: { x: look.x, y: look.y, distance: look.distance, aoa: look.aoa, fov: look.fov, rotation: look.rotation, roll: look.roll }, studioCamera: camera, selectedParkingCamera: selected, viewSettled: still.settled, settledMs: still.ms, changedShare: still.changed ?? null };
  }

  async close() {
    if (!this.editor || this.editorExited) return { closed: true, answered: [] };
    const answered = [];
    try {
      return await this.closeSteps(answered);
    } catch (e) {
      if (e instanceof EditorCrashed) return { closed: true, crashed: true, answered, dialogs: e.dialogs, message: CRASH_MESSAGE, screen: e.screen };
      throw e;
    }
  }

  async closeSteps(answered) {
    let first = this.windows(), menu = null;
    // A menu left open (a --click on a title): the main window ignores its close meanwhile, so it is closed first.
    if (barMenus(first).length) {
      menu = await this.closeMenu();
      first = this.windows();
    }
    const { main } = first;
    if (main) this.x("close", main.id);
    let closeSent = this.now(), resent = 0;
    const deadline = this.now() + Math.min(this.opts.timeout, 120) * 1000;
    // The dialogs "n" was typed into, per window: again only after 5 s (a key that didn't take), at most 3 times; one
    // that stays then is left alone up to the deadline, not typed into every half second.
    const typed = new Map();
    while (this.now() < deadline) {
      await this.wait(500);
      const w = this.windows();
      if (!w.main && !w.dialogs.length && !w.palettes.length) {
        // The windows are gone; the processes follow. Waited for (bounded): the prefix's wineserver, then the
        // editor's own exit event, so the next start neither meets them nor takes their late exit for its own.
        this.wineserver(["-w"], EXIT_WAIT_MS);
        const exited = await waitExit(this.editor, EXIT_WAIT_MS, this.clock);
        if (!exited) this.killEditor();
        else this.endIdleServer();
        this.editorExited = true;
        return { closed: true, answered, ...(menu ? { menuClosed: menu } : {}), ...(resent ? { closeResent: resent } : {}), ...(exited ? {} : { killed: "the editor's processes stayed after its windows closed" }) };
      }
      // A module window the run opened (the Sound Editor) goes with the editor: not a question to answer.
      const asking = w.dialogs.filter((d) => !isReopenedModule(d.title));
      // The main window still there and nothing asked 5 s after its close: the menu bar is active (an Escape after a
      // menu leaves it so, and the close is ignored meanwhile). Escape into it leaves the bar; then the close again.
      if (w.main && !asking.length && this.now() - closeSent >= CLOSE_RESEND_MS && resent < 2) {
        this.x("key", "--window", w.main.id, "Escape");
        await this.wait(200);
        this.x("close", w.main.id);
        closeSent = this.now();
        resent++;
        continue;
      }
      for (const d of asking) {
        // "Save changes to …?" is a message box titled "Warning" (Yes, No, Cancel): "n" is its "No".
        const action = closeAction(d, w.main);
        if (action === "crash") this.crashed([{ title: d.title, class: d.class, program: programOfPid(d) }]);
        if (action === "no") {
          const t = typed.get(d.id);
          if (t && (t.count >= CLOSE_TYPES || this.now() - t.at < CLOSE_RETYPE_MS)) continue;
          this.x("key", "--window", d.id, "n");
          typed.set(d.id, { at: this.now(), count: (t?.count ?? 0) + 1 });
          if (!t) answered.push(d.title || "(untitled)");
        } else {
          const screen = this.dialogShot("close");
          return { closed: false, dialogs: this.describeDialogs([d]), screen };
        }
      }
    }
    return { closed: false, timeout: true, screen: this.dialogShot("close") };
  }

  /** Stops whatever the run started. The prefix's wineserver is killed whether or not an editor was started (the
   *  locale's `reg` starts one before), at most 20 s and failures tolerated. Synchronous: it runs from signal handlers. */
  stop() {
    this.wineserver(["-k"], EXIT_WAIT_MS);
    if (this.editor?.pid) try { process.kill(-this.editor.pid, "SIGKILL"); } catch { /* gone */ }
    this.cleanupPrefix();
    if (this.xvfb && !this.xvfbExited && this.xvfb.exitCode === null && this.xvfb.signalCode === null) {
      try { this.xvfb.kill("SIGTERM"); } catch { /* gone */ }
      // Waited for (synchronously): gone within 5 s, else killed. A zombie counts as gone (node reaps it only when the
      // event loop turns, which this loop doesn't let happen).
      const until = Date.now() + 5000;
      while (Date.now() < until) {
        if (this.procGone(this.xvfb.pid)) return;
        spawnSync("sleep", ["0.1"]);
      }
      try { process.kill(this.xvfb.pid, "SIGKILL"); } catch { /* gone */ }
    }
  }
}

async function main() {
  const { opts, steps, looks } = parseArgs(process.argv.slice(2));
  if (opts.help || !steps.length) {
    // The header comment of this file is the help text (options, then the steps).
    const head = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");
    console.log(head.slice(0, Math.max(1, head.findIndex((l) => !l.startsWith("//")))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    return 0;
  }
  // stepExtra: what the step's own line also says (the wait for the editor an input step did first: ensureReady).
  let stepExtra = null;
  const out = (o) => console.log(JSON.stringify(stepExtra ? { ...o, ...stepExtra } : o));
  // The slot decides the farm, the prefix and the lock together (we-setup slotPaths): set before any of them is read.
  if (opts.slot !== undefined) process.env.W3PROJ_WE_SLOT = String(opts.slot);
  const game = gameDir(opts.game ?? undefined);
  let why = missing(game);
  if (!why && opts.renderer === "gpu" && !gpuIcds().length) why = `no hardware Vulkan driver for --renderer gpu (a manifest other than lavapipe's in ${ICD_DIRS.join(" or ")})`;
  if (!why && opts.renderer !== "gpu" && !lavapipeIcds().length) why =`no lavapipe Vulkan driver (lvp_icd*.json in ${ICD_DIRS.join(" or ")}; Debian/Ubuntu: mesa-vulkan-drivers)`;
  if (!why) {
    try {
      const { tool } = protonFor(game);
      if (!wineserverPath(tool)) why = `the Proton build ${tool} has no wineserver (files/bin or dist/bin)`;
    } catch (e) { why = e.message; }
  }
  if (why) {
    out({ skipped: why });
    console.error(`we-drive: skipped, ${why} (local only: it needs the installed game, Proton, Xvfb, bubblewrap)`);
    return 0;
  }
  // Refused before anything starts: an install without English text has dialogs we-drive can't read.
  textLocale(readFileSync(join(game, ".build.info"), "utf8"));
  // The lock first: setting up may rebuild the farm (another game build), which must not happen under another run's
  // live editor, nor in two fresh runs at once.
  // --alone: every slot's lock (no other editor runs meanwhile), else the slot's own.
  const sayLock = (m) => console.error(`we-drive: ${m}`);
  const release = opts.alone ? await takeAllSlots(sayLock, { slots: [...new Set([...existingSlots(), currentSlot()])] }) : await takeLock(sayLock);
  let s = null;
  const stopAll = () => {
    try { s?.stop(); } finally { release(); }
  };
  const onSignal = () => { stopAll(); process.exit(130); };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  process.on("SIGHUP", onSignal);
  // An error nothing caught (a stream's, a timer's) or a closed stdout (EPIPE: the reader went) would end the process
  // past the finally below: the editor, its wineserver and Xvfb would stay, the lock with them.
  const onFatal = (e) => {
    try { console.error(`we-drive: ${e?.message ?? e}`); } catch { /* stderr gone too */ }
    stopAll();
    process.exit(1);
  };
  process.on("uncaughtException", onFatal);
  process.on("unhandledRejection", onFatal);
  process.stdout.on("error", onFatal);
  pruneArtefacts(opts.work);
  let failed = false, lookIndex = 0, mapsStarted = 0;
  try {
    setup(game);
    s = new Session(opts, game);
    await s.startDisplay();
    for (const [step, arg] of steps) {
      stepExtra = null;
      try {
        // Keys, clicks and menus before the editor has loaded are lost: wait for it as --wait-ready does.
        if (INPUT_STEPS.has(step)) {
          const r = await s.ensureReady();
          if (r) stepExtra = { waitedReadyMs: r.readyMs };
        }
        if (step === "--map") {
          const map = resolve(arg);
          if (!existsSync(map)) throw new Error(`no map at ${map}`);
          const first = mapsStarted++ === 0 || !!opts.looksEveryMap, info = {};
          const running = s.running();
          const dialogs = running ? s.windows().dialogs : [];
          let via = mapAction(running, dialogs), fellBack = null;
          const left = via === "restart" ? dialogs.filter((d) => isReopenedModule(d.title)).map((d) => d.title) : [];
          // A module window the map before left open: a new editor for this map, so nothing of it carries over.
          if (via === "restart") s.killEditor();
          if (via === "open") {
            try {
              Object.assign(info, await s.openMap(map, first ? looks : []));
            } catch (e) {
              if (e instanceof EditorCrashed) throw e;
              // The open failed: the editor is stopped and started again with the map.
              fellBack = e.message;
              s.killEditor();
              via = "restart";
            }
          }
          if (via !== "open") await s.start(map, first ? looks : []);
          out({ step, map, via, ...(fellBack ? { openFailed: fellBack } : {}), ...(left.length ? { modulesLeft: left } : {}), ...info, display: s.display, ...(looks.length ? { cameras: looks.length } : {}) });
        } else if (step === "--open") {
          const map = resolve(arg);
          if (!existsSync(map)) throw new Error(`no map at ${map}`);
          mapsStarted++;
          out({ step, map, via: "open", ...(await s.openMap(map, opts.looksEveryMap ? looks : [])), display: s.display });
        } else if (step === "--start") {
          await s.start(null);
          out({ step, display: s.display });
        } else if (step === "--wait-ready") {
          const r = await s.waitReady();
          out({ step, ...r });
          if (!r.ready) { failed = true; break; }
        } else if (step === "--compare-ready") {
          if (opts.dayNight !== "fixed") throw new Error("--compare-ready wants the day and night fixed");
          const r = await s.waitReady();
          if (!r.ready) { out({ step, ...r }); failed = true; break; }
          out({ step, ...r, dayNight: opts.dayNight, ...(await s.gameView("on")) });
        } else if (step === "--compare-ready-unlit") {
          const r = await s.waitReady();
          if (!r.ready) { out({ step, ...r }); failed = true; break; }
          const gv = await s.gameView("off");
          out({ step, ...r, ...gv, lighting: (await s.viewItem("Lighting", "off")).state });
        } else if (step === "--look") {
          out({ step, ...(await s.look(lookIndex++)) });
        } else if (step === "--view-menu") {
          out({ step, items: await s.viewMenu() });
        } else if (step === "--view") {
          const eq = arg.lastIndexOf("=");
          if (eq < 1) throw new Error("--view wants NAME=on|off|status");
          out({ step, ...(await s.viewItem(arg.slice(0, eq), arg.slice(eq + 1))) });
        } else if (step === "--advanced") {
          const eq = arg.lastIndexOf("=");
          if (eq < 1) throw new Error("--advanced wants NAME=on|off|status");
          out({ step, ...(await s.advancedItem(arg.slice(0, eq), arg.slice(eq + 1))) });
        } else if (step === "--shot") {
          const { main } = s.mainOrThrow();
          out({ step, ...s.shot(arg, s.viewRect(main)) });
        } else if (step === "--shot-window") {
          const { main } = s.mainOrThrow();
          out({ step, ...s.shot(arg, main.rect) });
        } else if (step === "--shot-screen") {
          out({ step, ...s.shot(arg, null) });
        } else if (step === "--clipboard") {
          out({ step, ...s.x("clipboard", resolve(arg)) });
        } else if (step === "--key") {
          // To the open dialog if there is one, else to the main window (without a window manager the keyboard
          // stays with whatever was clicked last, e.g. the tool palette).
          // KEY@MS holds it down MS (the X server's autorepeat runs meanwhile).
          const m = /^(.+?)(?:@(\d+))?$/.exec(arg);
          const w = s.windows();
          const to = w.dialogs.at(-1) ?? w.main;
          const r = s.x("key", ...(to ? ["--window", to.id] : []), m[1], ...(m[2] ? ["--hold", m[2]] : []));
          await s.wait(300);
          // F5 after --close-modules: the Sound Editor's X window back over the main window, where the editor shows it.
          const reshown = r.pressed === false ? null : s.reshowModule(m[1]);
          out({ step, key: m[1], ...(m[2] ? { holdMs: Number(m[2]) } : {}), ...(r.pressed === false ? { pressed: false, reason: r.reason } : {}), ...(reshown ? { reshown } : {}), dialogs: s.windows().dialogs.map((d) => d.title) });
        } else if (step === "--numlock") {
          // Num Lock as the X server holds it (it outlives an editor on the display): Num_Lock is pressed, into the
          // main window as --key does, only when the state differs, then read again.
          const { main } = s.windows();
          const r = s.x("numlock", arg, ...(main ? ["--window", main.id] : []));
          if (arg !== "status" && r.numlock !== arg) throw new Error(`Num Lock is still ${r.numlock} after ${r.pressed ? "pressing Num_Lock" : "no press"}${r.reason ? ` (${r.reason})` : ""}`);
          await s.wait(r.pressed ? 300 : 0);
          out({ step, numlock: r.numlock, was: r.was, pressed: r.pressed });
        } else if (step === "--campaign") {
          // A copy of the campaign where the Campaign Editor's Open dialog (Ctrl+O there) lists it: --type its name.
          const dir = openCampaignsDir();
          mkdirSync(dir, { recursive: true });
          copyFileSync(arg, join(dir, basename(arg)));
          out({ step, name: basename(arg), dir });
        } else if (step === "--type") {
          // Into the open dialog if there is one, else the main window, as --key.
          const w = s.windows();
          const to = w.dialogs.at(-1) ?? w.main;
          s.x("type", ...(to ? ["--window", to.id] : []), arg);
          await s.wait(300);
          out({ step, typed: arg.length, dialogs: s.windows().dialogs.map((d) => d.title) });
        } else if (step === "--export-minimap") {
          const r = await s.exportMinimap(arg.file, arg.options ?? null);
          out({ step, ...r });
          if (!r.exported) { failed = true; break; }
        } else if (step === "--click" || step === "--double-click") {
          if (!/^\d+,\d+$/.test(arg)) throw new Error(`${step} wants X,Y`);
          s.act("click", arg, ...(step === "--double-click" ? ["--double"] : []));
          await s.wait(300);
          out({ step, at: arg, dialogs: s.windows().dialogs.map((d) => d.title) });
        } else if (step === "--drag") {
          s.act("drag", arg.from, arg.to, "--ms", arg.ms, ...(arg.mod ? ["--mod", arg.mod] : []), ...(arg.button ? ["--button", arg.button] : []), "--hold", arg.hold ?? DEFAULT_DRAG_HOLD);
          await s.wait(300);
          out({ step, from: arg.from, to: arg.to, ms: arg.ms, hold: arg.hold ?? DEFAULT_DRAG_HOLD, ...(arg.mod ? { mod: arg.mod } : {}), ...(arg.button ? { button: arg.button } : {}), dialogs: s.windows().dialogs.map((d) => d.title) });
        } else if (step === "--move") {
          if (!/^\d+,\d+$/.test(arg)) throw new Error("--move wants X,Y");
          s.act("move", arg);
          out({ step, at: arg });
        } else if (step === "--wheel") {
          // Mouse wheel over the terrain view (its middle, or N@X,Y at a position of the display): positive zooms in
          // (button 4), negative out (button 5).
          // +MOD holds that key while turning (Ctrl+wheel: the view's far clipping).
          const { n, at: given, mod } = arg;
          const { main } = s.mainOrThrow();
          const [vx, vy, vw, vh] = s.viewRect(main);
          const at = given ?? `${vx + Math.round(vw / 2)},${vy + Math.round(vh / 2)}`;
          for (let i = 0; i < Math.abs(n); i++) {
            s.x("click", at, "--button", n > 0 ? 4 : 5, ...(mod ? ["--mod", mod] : []));
            await s.wait(100);
          }
          await s.wait(500);
          out({ step, notches: n, at, ...(mod ? { mod } : {}) });
        } else if (step === "--close-modules") {
          // "closed" are the ones asked; "byMenu" went through their own File > Close Module (the Sound Editor); the
          // Trigger Editor ignores the close: "stayed" names what is still open (the next --map restarts the editor for it).
          out({ step, ...(await s.closeModules()) });
        } else if (step === "--windows") {
          const w = s.windows();
          const brief = (x) => ({ title: x.title, rect: x.rect });
          out({ step, main: w.main && brief(w.main), palettes: w.palettes.map(brief), dialogs: w.dialogs.map(brief), menus: w.menus.map(brief) });
        } else if (step === "--game-view") {
          out({ step, ...(await s.gameView(arg)) });
        } else if (step === "--fps") {
          const { main } = s.mainOrThrow();
          // Never more changes a second than the frame cap: it goes with the count (--frame-cap 0 for the editor's own rate).
          out({ step, ...s.x("frames", Number(arg), "--rect", s.viewRect(main).join(",")), frameCap: opts.frameCap });
        } else if (step === "--idle") {
          // The editor's own work after the step before (a window opening, a list filling): quiet CPU and an unchanged
          // window set, 30 s at most. Replaces most of the --sleep steps.
          const r = await s.idle("the editor to go quiet");
          out({ step, ...r });
        } else if (step === "--wait-window") {
          // The window the step before opened: it is there (title contains ARG) and has stood still for 400 ms.
          const r = await s.idle(`a window titled "${arg}"`, { window: arg });
          out({ step, window: arg, ...r });
        } else if (step === "--sleep") {
          await s.sleepWatching(Number(arg));
          out({ step });
        } else if (step === "--save" || step === "--save-shadows") {
          const r = await s.save(arg, { shadows: step === "--save-shadows" });
          out({ step, ...r });
          if (!r.saved) { failed = true; break; }
        } else if (step === "--close") {
          const r = await s.close();
          out({ step, ...r });
          // A crash on close closed the editor, but the run failed (its result isn't to be trusted).
          if (!r.closed || r.crashed) { failed = true; break; }
        }
      } catch (e) {
        failed = true;
        out({ step, arg, error: e.message, ...(e.crashed ? { crashed: true, dialogs: e.dialogs, screen: e.screen } : {}) });
        break;
      }
    }
    return failed ? 1 : 0;
  } finally {
    stopAll();
  }
}

// Run as a program, not imported (a test bundles this file, so import.meta.url can't tell).
if (process.argv[1] && basename(process.argv[1]) === "we-drive.mjs") {
  try {
    process.exit(await main());
  } catch (e) {
    console.error(`we-drive: ${e.message}`);
    process.exit(1);
  }
}
