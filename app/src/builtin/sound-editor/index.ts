// Sound Editor: the map's sounds and music (war3map.w3s.json) like the World
// Editor's Sound Editor. Left: the game's sound files by folder and the map's
// imported ones, with search and playback; "Add as sound" / "Add as music".
// Right: the map's sounds and the selected one's settings. Sounds that play a
// game sound label keep their settings unset (the label's values apply), as
// the World Editor stores them.

import { SOUND_LIMITS, soundNumber } from "./numbers";
import type { StoredNumber } from "../../lib/formats/numbers";
import { withColorTools } from "../../extensions/colortools";
import type { ExtensionContext, W3Api } from "../../extensions/api";
import { toArchiveName } from "../../lib/formats/archivepath";
import { readImported } from "../../lib/imports";
import { lookupWestring, parseIni, parseSlk } from "../../lib/formats/text";
import { renameInTriggers } from "../../lib/triggers/renamed";
import { ident } from "../../lib/script/names";
import { bindUndoKeys, History } from "../../lib/undo";
import { addKeyContext } from "../../lib/keybindings";
import { exportSound, replaceSound } from "./soundfiles";
import { findSoundUsages, removeUnusedSounds } from "./usage";
import { h } from "../../workbench/dom";
import { errorText, isNotFoundError, orNullIfMissing } from "../../lib/oserror";
import { readWts, StringTable, writeWts, WtsCutError } from "../../lib/formats/wts";
import { DialogueStrings, setDialogueString } from "./dialogue";
import { textCodec, UnencodableError, type TextCodec } from "../../lib/formats/codepage";
import { projectWithFiles, stringNumbersTaken } from "../../lib/formats/mapdoc";
import { addLocaleStrings, isLocaleWts } from "../../lib/formats/localewts";
import { Listeners } from "../../lib/listeners";
import { SOUNDS_SERVICE, type SoundsService } from "../../extensions/services";
import { editMapDoc } from "../../extensions/mcpdocs";
import { importedPath } from "../../lib/imports";
import { readMapDoc, requireMap } from "../../lib/formats/mapdoc";
import { describeSound, emptySounds, removeSound, setSound, type SoundFacts, type ToolSoundsDoc } from "./tools";
import {
  findLabel, isUnset, labelNamed, labelValue, type LabelSetting, labelIndex, logicalPath, newSound, soundName, IMPORTED, LOOPING, MUSIC, SOUND_EXTENSIONS, STOP_OUT_OF_RANGE, THREE_D, UNSET,
  sortSounds, stepVolume, type Sound, type SoundLabel,
} from "./sounds";
import { audioType, PreviewPlayer, previewVolume, setPlaybackVolume, setPreviewVolume, soundFromBytes, soundPreview } from "../../lib/audio/preview";
import { keptUntilGameReload } from "../../lib/modecache";

const RAW = "map/war3map.w3s", FILE = `${RAW}.json`, WTS = "map/war3map.wts";
const SOUND_INFO = ["AbilitySounds", "AmbienceSounds", "AnimSounds", "CinematicSounds", "DialogSounds", "DialogueCreepsBase", "DialogueDemonBase",
  "DialogueHumanBase", "DialogueNagaBase", "DialogueNightElfBase", "DialogueOrcBase", "DialogueUndeadBase", "EnvironmentSounds", "SoundAssetCombat",
  "UISounds", "UnitAckSounds", "UnitCombatSounds"];

interface SoundsDoc { format?: string; version: number; sounds: Sound[] }
interface GameSounds {
  /** Logical path → full storage path (first layer found). */
  files: Map<string, string>;
  labels: Map<string, SoundLabel>;
  channels: [number, string][];
  effects: [string, string][];
}

const loadGameSounds = keptUntilGameReload((w3: W3Api): Promise<GameSounds> => (async () => {
    const text = (p: string) => w3.game.readText(p).catch(() => "");
    const files = new Map<string, string>();
    for (const full of await w3.game.list()) {
      if (!SOUND_EXTENSIONS.test(full) || !/^War3\.w3mod:/i.test(full)) continue;
      const p = logicalPath(full);
      if (!files.has(p)) files.set(p, full);
    }
    const strings = new Map<string, string>();
    for (const sec of parseIni(await text("UI\\WorldEditStrings.txt")).values()) for (const [k, v] of sec) strings.set(k.toUpperCase(), v);
    const str = (k: string) => lookupWestring(strings, k) ?? k;
    const wed = parseIni(await text("UI\\WorldEditData.txt"));
    const channels = [...(wed.get("SoundChannels") ?? new Map())].map(([k, v]): [number, string] => [Number(k), str(v.split(",")[1] ?? k)])
      .filter(([k]) => Number.isFinite(k)).sort((a, b) => a[0] - b[0]);
    const effects = parseSlk(await text("UI\\SoundInfo\\EAXDefs.slk")).filter((r) => r.EAXLabel)
      .map((r): [string, string] => [r.EAXLabel, str(r.DisplayText || r.EAXLabel)]);
    const labels = labelIndex(await Promise.all(SOUND_INFO.map(async (n) => parseSlk(await text(`UI\\SoundInfo\\${n}.slk`)))));
    return { files, labels, channels, effects };
  })());

/** Plays a sound file: imported ones from the project, game ones from storage (other extensions tried). The audio
 *  and its object URL (to stop it and free the URL), or null (said why) when there's nothing to play. */
async function playSoundFile(w3: W3Api, path: string, game: GameSounds | null, music = false): Promise<{ audio: HTMLAudioElement; url: string } | null> {
  // Under its name on disk, whatever the case the sound names (as the game finds it).
  let bytes: Uint8Array | null = await readImported(w3, path).catch(() => null);
  if (!bytes && game) {
    // The list is by paths with `\`; a sound names its file with either separator.
    const key = path.replace(/\//g, "\\");
    const full = game.files.get(key)
      ?? [".flac", ".mp3", ".wav", ".ogg"].map((e) => game.files.get(key.replace(SOUND_EXTENSIONS, e))).find(Boolean);
    bytes = await w3.game.read(full ?? path, { shared: true }).catch(() => null);
  }
  if (!bytes) { void w3.window.showWarning(`Can't find ${path}.`); return null; }
  const { audio, url } = soundFromBytes(bytes, audioType(path));
  setPlaybackVolume(audio, previewVolume[music ? "music" : "sound"]);
  // Stopped before it began (Stop, another Play, the editor closed): no warning for that.
  void audio.play().catch((e) => { if ((e as Error)?.name !== "AbortError") void w3.window.showWarning(`Can't play ${path}: ${errorText(e)}`); });
  return { audio, url };
}

/** The commands whose keys the Sound Editor reads itself (bound under its context in extension.json). */
const SOUND_KEY_COMMANDS = new Set(["w3.sounds.moveUp", "w3.sounds.moveDown", "w3.sounds.sort", "w3.sounds.volumeUp", "w3.sounds.volumeDown",
  "w3.sounds.musicVolumeUp", "w3.sounds.musicVolumeDown"]);
/** Why `name` (without gg_snd_) can't be the name of `s` among `sounds`, or null if it can. */

export function soundNameProblem(sounds: readonly Sound[], s: Sound, name: string): string | null {
  const n = `gg_snd_${name.trim()}`;
  return !/^gg_snd_[A-Za-z][A-Za-z0-9_]*$/.test(n) || n.endsWith("_") || sounds.some((x) => x !== s && x.name === n)
    ? "Names start with a letter, use letters, digits and _ (not at the end) and are unique." : null;
}

/** The sound played by w3.sounds.play (one at a time). */
const playing = soundPreview;
const stopPlaying = () => playing.stop();

/** The Sound Editor shown (the active tab; the one opened last until a tab is switched), for the commands of the palette. */
let current: SoundEditor | null = null;
const needEditor = () => {
  if (!current) throw new Error("Open the Sound Editor and select a sound first.");
  return current;
};

/** SoundsService.onDidEdit's listeners. */
const edits = new Listeners();

export function activate(w3: W3Api, ctx: ExtensionContext) {
  const service: SoundsService = {
    liveSounds: () => (current?.canEdit ? current.sounds : null),
    onDidEdit: (listener) => edits.add(listener),
  };
  /** What set_sound goes by: the game's sound files, labels, channels and effects, and the map's imported files. */
  const soundFacts = async (): Promise<SoundFacts> => {
    const game = await loadGameSounds(w3);
    const inGame = (path: string) => {
      const key = path.replace(/\//g, "\\");
      return game.files.has(key) || [".flac", ".mp3", ".wav", ".ogg"].some((e) => game.files.has(key.replace(SOUND_EXTENSIONS, e)));
    };
    return {
      fileKind: (path) => (importedPath(w3, path.replace(/\//g, "\\")) ? "map" : inGame(path) ? "game" : null),
      label: (path) => findLabel(game.labels, path),
      channels: game.channels.map(([n]) => n), effects: game.effects.map(([id]) => id),
    };
  };
  ctx.subscriptions.push(
    w3.mcp.registerTool("list_sounds", async () => {
      requireMap(w3);
      return ((await readMapDoc<ToolSoundsDoc>(w3, FILE))?.sounds ?? []).map(describeSound);
    }),
    w3.mcp.registerTool("set_sound", async (args) => {
      requireMap(w3);
      const facts = await soundFacts();
      let done: ReturnType<typeof setSound> | null = null;
      await editMapDoc<ToolSoundsDoc>(w3, "war3map.w3s", `Set sound ${typeof args.name === "string" && args.name.trim() ? args.name.trim() : String(args.file ?? "")}`,
        (doc) => { done = setSound(doc, args, facts); }, emptySounds);
      const r = done as ReturnType<typeof setSound> | null;
      if (!r) throw new Error("Nothing was changed.");
      return { ...(r.created ? { created: true } : r.changed ? { changed: true } : { changed: false, note: "It had these values already." }), sound: describeSound(r.sound) };
    }),
    w3.mcp.registerTool("remove_sound", async ({ name }) => {
      requireMap(w3);
      let gone = "";
      await editMapDoc<ToolSoundsDoc>(w3, "war3map.w3s", `Remove sound ${String(name)}`, (doc) => { gone = removeSound(doc, name).name; });
      return `Removed the sound ${gone}. list_problems shows triggers still using it.`;
    }),
    w3.services.provide(SOUNDS_SERVICE, service),
    w3.commands.register("w3.sounds.open", async () => {
      if (!w3.workspace.project()) throw new Error("Open or import a project first.");
      // The JSON form, else the raw file (decoded by the format engine); a map without sounds
      // opens an empty list, and the file is created on the first save. From the whole file list, not one still read.
      await projectWithFiles(w3);
      const files = new Set(w3.workspace.files().map((f) => f.path.replace(/\\/g, "/").toLowerCase()));
      if (!files.has(FILE) && files.has(RAW)) { await w3.editors.open(RAW, "w3.soundEditor"); return; }
      await w3.editors.open(FILE, "w3.soundEditor");
    }),
    // Plays a sound file (the map's or the game's) without opening anything: the Object Manager's Play Sound.
    w3.commands.register("w3.sounds.play", async (file: unknown) => {
      if (typeof file !== "string" || !file) throw new Error("w3.sounds.play takes a sound file.");
      return (await playing.play(async () => playSoundFile(w3, file, await loadGameSounds(w3).catch(() => null)))) !== null;
    }),
    // Rename or delete a map sound from elsewhere (the Object Manager), as the Sound Editor does by hand: it opens at the
    // sound, and the change is an unsaved undo step there (a rename reaches triggers and regions when saved). Delete asks
    // first. True when it was done.
    w3.commands.register("w3.sounds.soundAction", async (name: unknown, action: unknown, to?: unknown) => {
      if (typeof name !== "string" || (action !== "rename" && action !== "delete")) throw new Error("w3.sounds.soundAction takes a sound name and \"rename\" or \"delete\".");
      if (action === "rename" && (typeof to !== "string" || !to.trim())) throw new Error("Renaming needs a name.");
      await w3.commands.execute("w3.sounds.open");
      const editor = current;
      if (!editor) throw new Error("The Sound Editor didn't open.");
      if (!editor.canEdit) throw new Error("This sound list can't be changed here.");
      const s = editor.select(name);
      if (action === "rename") return editor.rename(s, (to as string).replace(/^gg_snd_/, ""));
      if (!(await w3.window.askDelete(`Delete the sound ${name.replace(/^gg_snd_/, "")}? Triggers and regions using it keep its name.`, "Delete"))) return false;
      // The editor closed during the question: nothing is done.
      if (current !== editor) return false;
      editor.remove(s);
      return true;
    }),
    // Opens the Sound Editor at a map sound (a usage's place, lib/usages.ts).
    w3.commands.register("w3.sounds.reveal", async (name: unknown) => {
      if (typeof name !== "string" || !name) throw new Error("w3.sounds.reveal takes a sound name.");
      await w3.commands.execute("w3.sounds.open");
      if (!current) throw new Error("The Sound Editor didn't open.");
      current.select(name);
    }),
    { dispose: stopPlaying },
    // Move Sound Variable Up/Down, Sort Sound Variables (one undo step each; false = nothing to move) and the preview volume.
    w3.commands.register("w3.sounds.moveUp", () => needEditor().move(-1)),
    w3.commands.register("w3.sounds.moveDown", () => needEditor().move(1)),
    w3.commands.register("w3.sounds.sort", () => needEditor().sort()),
    w3.commands.register("w3.sounds.volumeUp", () => needEditor().stepVolume("sound", 1)),
    w3.commands.register("w3.sounds.volumeDown", () => needEditor().stepVolume("sound", -1)),
    w3.commands.register("w3.sounds.musicVolumeUp", () => needEditor().stepVolume("music", 1)),
    w3.commands.register("w3.sounds.musicVolumeDown", () => needEditor().stepVolume("music", -1)),
    w3.commands.register("w3.sounds.export", () => needEditor().exportCurrent()),
    w3.commands.register("w3.sounds.replace", () => needEditor().replaceCurrent()),
    // Where a sound is used (triggers, scripts, regions): the given sound, else the selected one.
    w3.commands.register("w3.sounds.findUsages", async (name?: unknown) => {
      if (!w3.workspace.project()) throw new Error("Open or import a project first.");
      const sound = typeof name === "string" ? name : needEditor().selectedName();
      if (!sound) throw new Error("Select one of the map's sounds first.");
      return findSoundUsages(w3, sound);
    }),
    // Takes the sounds nothing names out of the list, after a question and a checkpoint.
    w3.commands.register("w3.sounds.removeUnused", async () => {
      if (!w3.workspace.project()) throw new Error("Open or import a project first.");
      await w3.commands.execute("w3.sounds.open");
      const editor = current;
      if (!editor) throw new Error("The Sound Editor didn't open.");
      if (!editor.canEdit) throw new Error("This sound list can't be changed here.");
      return removeUnusedSounds(w3, () => editor.sounds.map((s) => s.name), (names) => { if (current === editor) editor.removeNamed(names); });
    }),
    w3.editors.registerProvider("w3.soundEditor", {
      async resolve(el, doc) {
        // The raw file goes through the format engine both ways.
        const raw = !doc.path.toLowerCase().endsWith(".json");
        const root = requireMap(w3).root;
        const isNew = !raw && !w3.workspace.files().some((f) => f.path.toLowerCase() === doc.path.toLowerCase());
        const sounds: SoundsDoc = isNew ? { format: "w3proj.sounds/1", version: 3, sounds: [] }
          : JSON.parse(raw ? await w3.backend.invoke<string>("codec_decode", { root, path: doc.path }) : await doc.readText());
        sounds.sounds ??= [];
        // Names as last saved, to carry renames into triggers and regions.
        const savedName = new Map(sounds.sounds.map((x) => [x, x.name]));
        // Undo restores into the same sound objects (by a stable id), so the rename tracking holds.
        const ids = new WeakMap<Sound, number>();
        const byId = new Map<number, Sound>();
        const idOf = (x: Sound) => {
          let i = ids.get(x);
          if (i === undefined) { ids.set(x, i = byId.size); byId.set(i, x); }
          return i;
        };
        // The dialogue texts and speaker names (war3map.wts): absent is an empty table, there but unreadable shows the keys only.
        const { strings, error: stringsError } = await readDialogueStrings(w3);
        const take = () => JSON.stringify([sounds.sounds.map((x) => [idOf(x), x]), strings?.state() ?? []]);
        const history = new History(take, (state) => {
          const [list, texts] = JSON.parse(state) as [[number, Sound][], [number, string][]];
          sounds.sounds = list.map(([i, data]) => {
            const x = byId.get(i)!;
            for (const k of Object.keys(x)) delete (x as unknown as Record<string, unknown>)[k];
            return Object.assign(x, data);
          });
          strings?.restore(texts);
          doc.setDirty(history.dirty);
          editor.refresh();
          if (current === editor) edits.fire();
        });
        const changed = () => { if (history.commit() && current === editor) edits.fire(); doc.setDirty(history.dirty); };
        // The TRIGSTR numbers the map's files refer to and those a pack dropped and recorded (new dialogue keys go after
        // them, as Move Texts numbers), read in the background; the sounds' own keys come from the live list.
        // Taken from the whole file list (right after an open it may still be read): a file not listed yet isn't none.
        const otherRefs = strings && !doc.readOnly ? w3.workspace.filesReady().then(() => {
          if (w3.workspace.project()?.root !== root) throw new Error("the project changed meanwhile");
          return stringNumbersTaken(w3, w3.workspace.files().map((f) => f.path));
        }) : null;
        otherRefs?.catch(() => {});
        const editor = new SoundEditor(w3, el, sounds, changed, !doc.readOnly, strings, stringsError, otherRefs);
        current = editor;
        addKeyContext(el, "soundEditor");
        // Switching tabs: the commands and the Object Manager follow the Sound Editor that is shown.
        const activeSub = w3.editors.onDidChangeActive((a) => {
          if (a?.editor !== "w3.soundEditor" || a.path !== doc.path || current === editor) return;
          current = editor;
          edits.fire();
        });
        const unbindUndo = bindUndoKeys(el, () => history.undo(), () => history.redo(), (e) => w3.keybindings.commandsFor(e));
        // Keys bound under this element's context (Move Up/Down, Sort, the volumes) the workbench leaves to the element.
        const onOwnKey = (e: KeyboardEvent) => {
          const own = w3.keybindings.commandsFor(e).find((c) => SOUND_KEY_COMMANDS.has(c));
          if (!own) return;
          e.preventDefault();
          w3.commands.execute(own).catch((err) => { w3.window.showError(String(err instanceof Error ? err.message : err)); });
        };
        el.addEventListener("keydown", onOwnKey);
        const unbindKeys = () => { unbindUndo(); el.removeEventListener("keydown", onOwnKey); };
        void loadGameSounds(w3).then((g) => editor.setGame(g), (e) => editor.setGameError(String(e)));
        return {
          undo: () => { history.undo(); },
          redo: () => { history.redo(); },
          async save() {
            // A dialogue text the game would cut (a "}"): the save stops with the reason, nothing written.
            const cuts = strings?.cuts() ?? [];
            if (cuts.length) throw new WtsCutError(cuts);
            // What is written, taken up front: an edit made while the save writes stays unsaved.
            const taken = take();
            const body = JSON.stringify(sounds);
            const text = raw ? null : await w3.backend.invoke<string>("codec_canonicalize", { root, path: doc.path, text: body });
            // The strings before the sounds that name them: a save that stops between leaves an unused string, not a
            // sound naming a missing one.
            if (strings) await saveDialogueStrings(w3, strings);
            if (raw) await w3.backend.invoke("codec_write", { root, path: doc.path, text: JSON.stringify({ format: "w3proj.sounds/1", ...JSON.parse(body) }) });
            else await doc.writeText(text!);
            if (isNew) await w3.workspace.refresh();
            const renames = new Map(sounds.sounds.filter((x) => savedName.has(x) && savedName.get(x) !== x.name).map((x) => [savedName.get(x)!, x.name]));
            if (renames.size) await renameReferences(w3, renames);
            for (const x of sounds.sounds) savedName.set(x, x.name);
            history.markSaved(taken);
            doc.setDirty(history.dirty);
          },
          // Texts other editors save there show here (opened again when nothing is unsaved).
          watches: [WTS],
          dispose: () => {
            editor.dispose();
            unbindKeys();
            activeSub.dispose();
            if (current === editor) { current = null; edits.fire(); }
          },
        };
      },
    }),
  );
}

/** war3map.wts for the dialogue texts: a map without one gets an empty table (the file is made on the first dialogue
 *  text); one that is there but can't be read gives the reason, and the texts aren't edited. */
async function readDialogueStrings(w3: W3Api): Promise<{ strings: DialogueStrings | null; error: string | null }> {
  const listed = w3.workspace.files().some((f) => f.path.replace(/\\/g, "/").toLowerCase() === WTS);
  try {
    return { strings: new DialogueStrings(await readWts(w3.workspace, WTS)), error: null };
  } catch (e) {
    if (!listed && isNotFoundError(e)) return { strings: new DialogueStrings(null), error: null };
    return { strings: null, error: errorText(e) };
  }
}

/** Writes the dialogue strings changed here onto war3map.wts as it is on disk now (see DialogueStrings.merge). */
async function saveDialogueStrings(w3: W3Api, strings: DialogueStrings) {
  if (!strings.pending().size) return;
  let current: string | null;
  try {
    current = await readWts(w3.workspace, WTS);
  } catch (e) {
    if (!isNotFoundError(e)) throw e;
    current = null;
  }
  const merged = strings.merge(current);
  if (merged === null) return;
  // The new strings go into the languages' tables too (lib/formats/localewts), all worked out before anything is
  // written, and written first: a save that stops between leaves an unused string there, not a missing one.
  const added = strings.added();
  const locales: { path: string; text: string }[] = [];
  if (added.length) {
    // Every language's table, so the file list must have them all (a table not listed yet would miss the strings).
    const root = w3.workspace.project()?.root;
    await w3.workspace.filesReady();
    if (w3.workspace.project()?.root !== root) throw new Error("Not saved: the project changed meanwhile.");
    for (const path of w3.workspace.files().map((f) => f.path).filter(isLocaleWts)) {
      const text = await readWts(w3.workspace, path).catch((e) => {
        throw new Error(`Not saved: ${path} can't be read (${errorText(e)}), so the new dialogue strings can't be added to it.`);
      });
      // A number the table has already came from an earlier save of these strings that stopped before war3map.wts was
      // written (the numbers went past the table's when they were given): that copy stays.
      const has = new StringTable(text);
      const out = addLocaleStrings(path, text, added.filter((b) => !has.has(b.num)));
      if (out !== text) locales.push({ path, text: out });
    }
  }
  for (const l of locales) await writeWts(w3.workspace, l.path, l.text);
  if (merged !== current) {
    await writeWts(w3.workspace, WTS, merged);
    if (current === null) await w3.workspace.refresh();
  }
  strings.saved(merged);
}

/** Renamed sounds in the regions' ambient sounds (the saved file) and in the triggers (w3.triggers.renameGlobals: the
 *  open Trigger Editor or the files, GUI parameters and, after a question, script text). */
async function renameReferences(w3: W3Api, renames: Map<string, string>) {
  const out = w3.output.channel("Sound Editor");
  const root = requireMap(w3).root;
  const regions = await orNullIfMissing(w3.workspace.readText("map/war3map.w3r.json"));
  if (regions) {
    const doc = JSON.parse(regions) as { regions: { sound?: string }[] };
    let n = 0;
    for (const r of doc.regions) if (r.sound && renames.has(r.sound)) { r.sound = renames.get(r.sound)!; n++; }
    if (n) {
      await w3.workspace.writeText("map/war3map.w3r.json", await w3.backend.invoke<string>("codec_canonicalize", { root, path: "map/war3map.w3r.json", text: JSON.stringify(doc) }));
      out.append(`renamed sounds in ${n} region${n === 1 ? "" : "s"}`);
    }
  }
  // A sound's name is its global (gg_snd_…); the Sound Editor only gives names that stay the same as identifiers.
  const pairs = [...renames].map(([from, to]) => [from.replace(/^gg_snd_/, ""), to.replace(/^gg_snd_/, "")] as [string, string])
    .filter(([from, to]) => renames.get(`gg_snd_${from}`) === `gg_snd_${to}` && ident(from) === from && ident(to) === to);
  if (pairs.length) await renameInTriggers(w3, "snd", pairs, "sounds");
}

class SoundEditor {
  private game: GameSounds | null = null;
  private browser = h("div.snd-browser");
  private list = h("div.snd-list");
  private detail = h("div.snd-detail");
  private selectedFile: { path: string; source: "game" | "map" } | null = null;
  private selected: Sound | null = null;
  /** Sounds whose Dialogue section was opened with "Add dialogue" (no keys exist until a text is typed). */
  private dialogueOpened = new WeakSet<Sound>();
  /** The file played from here, and whether as music (the volume keys move the music's or the sounds' volume). */
  private player = new PreviewPlayer<{ audio: HTMLAudioElement; url: string; music: boolean }>();
  private query = "";
  private open = new Set<string>();
  private tab: "game" | "map" = "game";
  private imported: string[] = [];
  /** The map text encoding as chosen when this editor opened: dialogue texts that aren't UTF-8 are shown and typed in it. */
  private codec: TextCodec;

  constructor(private w3: W3Api, el: HTMLElement, private doc: SoundsDoc, private changed: () => void, private editable: boolean,
    /** The dialogue texts (war3map.wts); null with the reason when it can't be read. */
    private strings: DialogueStrings | null, private stringsError: string | null,
    /** The TRIGSTR numbers the map's files refer to (null: read-only, or no string table). */
    private otherRefs: Promise<Set<number>> | null) {
    this.codec = textCodec((k) => w3.settings.get(k));
    el.classList.add("snd-editor");
    el.append(h("div.snd-left", {}, this.browser), h("div.snd-right", {}, this.list, this.detail));
    this.imported = this.importedFiles();
    // A file imported (or removed) while the editor is open shows in the Imported tab at once.
    this.filesSub = w3.workspace.onDidChange(() => {
      if (this.disposed) return;
      const now = this.importedFiles();
      if (now.length === this.imported.length && now.every((p, i) => p === this.imported[i])) return;
      this.imported = now;
      this.renderBrowser();
    });
    this.renderBrowser();
    this.renderList();
    this.renderDetail();
  }
  private filesSub: { dispose(): void };
  /** The map's sound files, as archive paths. */
  private importedFiles(): string[] {
    return this.w3.workspace.files().map((f) => f.path.replace(/\\/g, "/"))
      .filter((p) => p.startsWith("map/") && SOUND_EXTENSIONS.test(p)).map((p) => toArchiveName(p.slice(4)));
  }

  /** Export Sound: the selected sound's file, else the file selected on the left. */
  async exportCurrent() {
    const path = this.selected?.file ?? this.selectedFile?.path;
    if (!path) throw new Error("Select a sound, or a sound file on the left, first.");
    await exportSound(this.w3, path, this.game?.files ?? null);
  }
  /** Replace Internal Sound: the selected sound's file is replaced by one from disk. */
  async replaceCurrent() {
    if (!this.editable) throw new Error("This Sound Editor is read-only.");
    if (!this.selected) throw new Error("Select one of the map's sounds first.");
    await replaceSound(this.w3, this.selected.file);
  }
  private failed = (e: unknown) => void this.w3.window.showError(String((e as Error).message ?? e));

  setGame(g: GameSounds) { this.game = g; this.renderBrowser(); this.renderDetail(); }
  setGameError(msg: string) { this.browser.replaceChildren(h("p.muted", {}, `Game sounds unavailable: ${msg}`)); }
  private disposed = false;
  dispose() { this.disposed = true; this.stop(); this.filesSub.dispose(); }
  /** After undo/redo: the list and the selected sound (if it's still there). */
  refresh() {
    if (this.selected && !this.doc.sounds.includes(this.selected)) this.selected = null;
    this.renderList();
    this.renderDetail();
  }

  // ---- playback ---------------------------------------------------------------------
  private stop() {
    this.player.stop();
  }
  /** Plays a sound file: imported ones from the project, game ones from storage (other extensions tried). */
  private async play(path: string, music = false) {
    await this.player.play(async () => {
      const p = await playSoundFile(this.w3, path, this.game, music);
      return p && { ...p, music };
    });
  }
  /** Whether the map files this file as music (its entry's kind decides, not the file's type). */
  private isMusicFile(path: string): boolean {
    const key = path.replace(/\//g, "\\").toLowerCase();
    return this.doc.sounds.some((s) => !!(s.flags & MUSIC) && s.file.replace(/\//g, "\\").toLowerCase() === key);
  }
  /** Increase/Decrease Sound or Music Volume: the preview volume moves one step (VOLUME_STEP) within 0 to 1, a sound
   *  playing now follows. Returns the new volume. */
  stepVolume(kind: "sound" | "music", dir: -1 | 1): number {
    const v = stepVolume(previewVolume[kind], dir);
    setPreviewVolume(this.player, kind, v);
    void this.w3.window.showInfo(`${kind === "music" ? "Music" : "Sound"} volume ${Math.round(v * 100)}%`);
    return v;
  }

  // ---- browser ----------------------------------------------------------------------
  private renderBrowser() {
    const tabs = h("div.snd-tabs", {},
      h(`button${this.tab === "game" ? ".active" : ""}`, { onclick: () => { this.tab = "game"; this.renderBrowser(); } }, "Game sounds"),
      h(`button${this.tab === "map" ? ".active" : ""}`, { onclick: () => { this.tab = "map"; this.renderBrowser(); } }, `Imported (${this.imported.length})`));
    const search = h("input.snd-search", { type: "search", placeholder: "Search files", value: this.query,
      oninput: () => { this.query = search.value; clearTimeout(this.timer); this.timer = setTimeout(() => this.renderFiles(files), 150); } });
    const files = h("div.snd-files");
    const actions = h("div.snd-actions", {},
      h("button", { title: "Play the selected file", onclick: () => this.selectedFile && void this.play(this.selectedFile.path, this.isMusicFile(this.selectedFile.path)) }, "▶ Play"),
      h("button", { title: "Stop playback", onclick: () => this.stop() }, "■ Stop"),
      h("button", { title: "Save the selected file to a file of your own", onclick: () => this.selectedFile ? void exportSound(this.w3, this.selectedFile.path, this.game?.files ?? null).catch(this.failed) : this.failed(new Error("Select a sound file first.")) }, "Export…"),
      ...(this.editable ? [
        h("button", { onclick: () => this.add(false) }, "Add as sound"),
        h("button", { onclick: () => this.add(true) }, "Add as music"),
      ] : []));
    this.browser.replaceChildren(tabs, search, files, actions);
    this.renderFiles(files);
  }
  private timer: ReturnType<typeof setTimeout> | undefined;

  private renderFiles(box: HTMLElement) {
    const q = this.query.trim().toLowerCase();
    const all = this.tab === "map" ? this.imported : this.game ? [...this.game.files.keys()] : null;
    if (!all) { box.replaceChildren(h("p.muted", {}, "Reading the game's sound files…")); return; }
    const row = (path: string, label: string, depth: number) => {
      const active = this.selectedFile?.path === path;
      return h(`div.snd-file${active ? ".active" : ""}`, {
        style: { paddingLeft: `${8 + depth * 14}px` }, title: path,
        onclick: () => { this.selectedFile = { path, source: this.tab }; this.renderFiles(box); },
        ondblclick: () => void this.play(path, this.isMusicFile(path)),
      }, label);
    };
    // Searching: a flat list of matches (first 500).
    if (q) {
      const hits = all.filter((p) => p.toLowerCase().includes(q));
      box.replaceChildren(...hits.slice(0, 500).map((p) => row(p, p, 0)),
        ...(hits.length > 500 ? [h("p.muted", {}, `${hits.length - 500} more…`)] : []), ...(hits.length ? [] : [h("p.muted", {}, "No matches.")]));
      return;
    }
    // Otherwise folders, opened on click.
    const tree = new Map<string, string[]>();
    for (const p of all) {
      const i = p.lastIndexOf("\\");
      const dir = i < 0 ? "" : p.slice(0, i);
      tree.set(dir, [...(tree.get(dir) ?? []), p]);
    }
    const dirs = [...tree.keys()].sort();
    const rows: HTMLElement[] = [];
    const childDirs = (parent: string) => [...new Set(dirs.filter((d) => d !== parent && (parent === "" ? true : d.startsWith(`${parent}\\`)))
      .map((d) => d.slice(parent ? parent.length + 1 : 0).split("\\")[0]))].sort();
    const walk = (parent: string, depth: number) => {
      for (const name of childDirs(parent)) {
        const dir = parent ? `${parent}\\${name}` : name;
        const isOpen = this.open.has(dir);
        rows.push(h("div.snd-dir", { style: { paddingLeft: `${8 + depth * 14}px` }, onclick: () => {
          if (isOpen) this.open.delete(dir); else this.open.add(dir);
          this.renderFiles(box);
        } }, `${isOpen ? "▾" : "▸"} ${name}`));
        if (isOpen) walk(dir, depth + 1);
      }
      if (parent === "" || this.open.has(parent)) for (const p of (tree.get(parent) ?? []).sort()) rows.push(row(p, p.slice(parent ? parent.length + 1 : 0), depth));
    };
    walk("", 0);
    box.replaceChildren(...rows);
  }

  private add(music: boolean) {
    const f = this.selectedFile;
    if (!f) { void this.w3.window.showWarning("Select a sound file first."); return; }
    const taken = new Set(this.doc.sounds.map((s) => s.name));
    const label = !music && f.source === "game" && this.game ? findLabel(this.game.labels, f.path) : undefined;
    const s = newSound(soundName(f.path, taken), f.path, { music, imported: f.source === "map", label });
    this.doc.sounds.push(s);
    this.selected = s;
    this.changed();
    this.renderList();
    this.renderDetail();
  }

  // ---- the map's sounds ---------------------------------------------------------------
  /** Renames a sound (`name` without gg_snd_) as one undo step; its references follow when saved. False if refused. */
  rename(s: Sound, name: string): boolean {
    const problem = soundNameProblem(this.doc.sounds, s, name);
    if (problem) { void this.w3.window.showError(problem); return false; }
    const n = `gg_snd_${name.trim()}`;
    if (n === s.name) return false;
    s.name = n;
    if (s.variableName !== undefined) s.variableName = n;
    this.changed();
    this.renderList();
    this.renderDetail();
    return true;
  }
  /** Removes a sound from the map's list as one undo step. */
  remove(s: Sound) {
    if (!this.doc.sounds.includes(s)) return;
    this.doc.sounds = this.doc.sounds.filter((x) => x !== s);
    if (this.selected === s) this.selected = null;
    this.changed();
    this.renderList();
    this.renderDetail();
  }
  /** Move Sound Variable Up/Down: the selected sound swaps places with its neighbour (the order of war3map.w3s and of
   *  the script's sound declarations), one undo step. False at the end of the list or with nothing selected. */
  move(delta: -1 | 1): boolean {
    this.needEdit();
    const sounds = this.doc.sounds;
    const at = this.selected ? sounds.indexOf(this.selected) : -1;
    const to = at + delta;
    if (at < 0 || to < 0 || to >= sounds.length) return false;
    const list = sounds.slice();
    [list[at], list[to]] = [list[to], list[at]];
    this.doc.sounds = list;
    this.changed();
    this.renderList();
    return true;
  }
  /** Sort Sound Variables: by name (SORT_KEY), one undo step. False when the list is in that order already. */
  sort(): boolean {
    this.needEdit();
    const list = sortSounds(this.doc.sounds);
    if (list.every((s, i) => s === this.doc.sounds[i])) return false;
    this.doc.sounds = list;
    this.changed();
    this.renderList();
    return true;
  }
  private needEdit() { if (!this.editable) throw new Error("This sound list can't be changed here."); }
  /** The map's sound `name` (gg_snd_…), selected; throws if there's none. */
  select(name: string): Sound {
    const s = this.doc.sounds.find((x) => x.name === name);
    if (!s) throw new Error(`The map has no sound ${name}.`);
    this.selected = s;
    this.renderList();
    this.renderDetail();
    return s;
  }
  /** Removes the sounds called `names` as one undo step. */
  removeNamed(names: readonly string[]) {
    const gone = new Set(names);
    if (!this.doc.sounds.some((s) => gone.has(s.name))) return;
    this.doc.sounds = this.doc.sounds.filter((s) => !gone.has(s.name));
    if (this.selected && !this.doc.sounds.includes(this.selected)) this.selected = null;
    this.changed();
    this.renderList();
    this.renderDetail();
  }
  /** The selected sound's name (gg_snd_…), if any. */
  selectedName(): string | null { return this.selected?.name ?? null; }
  get canEdit() { return this.editable; }
  /** The map's sounds as they are here now (SoundsService.liveSounds). */
  get sounds(): readonly Sound[] { return this.doc.sounds; }

  private renderList() {
    const rows = this.doc.sounds.map((s) => h(`tr.snd-row${this.selected === s ? ".active" : ""}`, {
      onclick: () => { this.selected = s; this.renderList(); this.renderDetail(); },
      ondblclick: () => void this.play(s.file, !!(s.flags & MUSIC)),
      oncontextmenu: (e: MouseEvent) => {
        e.preventDefault();
        this.selected = s;
        this.renderList();
        this.renderDetail();
        this.w3.window.showContextMenu({ x: e.clientX, y: e.clientY }, [
          { label: "Export Sound…", run: () => void this.exportCurrent().catch(this.failed) },
          { label: "Find Usages…", run: () => void this.w3.commands.execute("w3.sounds.findUsages").catch(this.failed) },
          { label: "Replace Internal Sound…", disabled: !this.editable, run: () => void this.replaceCurrent().catch(this.failed) },
          { label: "Remove Unused Sounds…", disabled: !this.editable, run: () => void this.w3.commands.execute("w3.sounds.removeUnused").catch(this.failed) },
        ]);
      },
    },
    h("td", {}, s.name.replace(/^gg_snd_/, "")),
    h("td.muted", {}, s.flags & MUSIC ? "music" : [s.flags & THREE_D ? "3D" : "", s.flags & LOOPING ? "loop" : ""].filter(Boolean).join(" · ") || "sound"),
    h("td.snd-path", { title: s.file }, s.file)));
    this.list.replaceChildren(h("h3", {}, `Sounds in this map (${this.doc.sounds.length})`,
      ...(this.editable && this.doc.sounds.length ? [h("button.snd-unused", { title: "Take out the sounds no trigger, script or region names",
        onclick: () => void this.w3.commands.execute("w3.sounds.removeUnused").catch(this.failed) }, "Remove unused…")] : [])),
      this.doc.sounds.length
        ? h("table.snd-table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Name"), h("th", {}, "Kind"), h("th", {}, "File"))), h("tbody", {}, ...rows))
        : h("p.muted", {}, "No sounds yet: pick a file on the left and add it."));
  }

  private renderDetail() {
    const s = this.selected;
    if (!s) { this.detail.replaceChildren(h("p.muted", {}, "Select a sound to edit its settings.")); return; }
    const ro = !this.editable;
    const set = (f: () => void) => { f(); this.changed(); this.renderList(); };
    const labelled = !!s.assetLabel;
    const usedLabel = labelled && this.game ? labelNamed(this.game.labels, s.assetLabel!) : undefined;
    const text = (value: string, onSet: (v: string) => void, attrs: Record<string, unknown> = {}) => {
      const input = h("input", { type: "text", value, readOnly: ro, ...attrs, onchange: () => onSet(input.value) });
      return input;
    };
    /** Numbers; empty = unset (the label's or game's default) where allowed. */
    const num = (key: keyof Sound, label: string, opts: { unset?: number; min?: number; max?: number; kind: StoredNumber; hint?: string }) => {
      const v = s[key] as number;
      const isEmpty = opts.unset !== undefined && (opts.unset === UNSET ? isUnset(v) : v === opts.unset);
      const shown = () => (isEmpty ? "" : String(Math.round(v * 1000) / 1000));
      // An empty field of a labelled sound plays with the label's value: shown, greyed, where the label has one.
      const fromLabel = usedLabel && opts.hint === "label" ? labelValue(usedLabel, key as LabelSetting) : undefined;
      const hint = fromLabel !== undefined ? `label: ${Math.round(fromLabel * 1000) / 1000}` : opts.hint ?? "default";
      const input = h("input.snd-num", { type: "text", value: shown(), readOnly: ro,
        placeholder: opts.unset !== undefined ? hint : "", title: fromLabel !== undefined && isEmpty ? `Empty: the sound label ${usedLabel!.name} gives ${Math.round(fromLabel * 1000) / 1000}` : "", onchange: () => {
          const raw = input.value.trim();
          if (raw === "" && opts.unset !== undefined) { set(() => { (s[key] as number) = opts.unset!; }); return; }
          // A value the file can't hold, or past the editor's limits, is refused with why: the box shows the value kept.
          const t = soundNumber(opts.kind, raw, label, opts);
          if ("refused" in t) { void this.w3.window.showError(t.refused); input.value = shown(); return; }
          set(() => { (s[key] as number) = t.value; });
          input.value = String(t.value);
        } });
      return input;
    };
    const flag = (bit: number, label: string, title = "") => {
      const box = h("input", { type: "checkbox", checked: !!(s.flags & bit), disabled: ro, onchange: () => set(() => { s.flags = box.checked ? s.flags | bit : s.flags & ~bit; this.renderDetail(); }) });
      return h("label.snd-flag", { title }, box, label);
    };
    const select = (value: string, options: [string, string][], onSet: (v: string) => void) => {
      const opts = options.some(([k]) => k === value) ? options : [[value, value] as [string, string], ...options];
      const sel = h("select", { disabled: ro, onchange: () => onSet(sel.value) }, ...opts.map(([k, n]) => h("option", { value: k, selected: k === value }, n)));
      return sel;
    };
    const row = (label: string, ...control: (HTMLElement | string)[]) => h("div.snd-field", {}, h("label", {}, label), h("div", {}, ...control));

    const name = text(s.name.replace(/^gg_snd_/, ""), (v) => {
      if (!this.rename(s, v)) name.value = s.name.replace(/^gg_snd_/, "");
    });
    const music = !!(s.flags & MUSIC);
    const channels = (this.game?.channels ?? []).map(([k, n]): [string, string] => [String(k), n]);
    const parts: HTMLElement[] = [
      h("div.snd-head", {}, h("h3", {}, music ? "Music" : "Sound"),
        h("button", { onclick: () => void this.play(s.file, music) }, "▶ Play"),
        h("button", { onclick: () => this.stop() }, "■ Stop"),
        h("button", { title: "Where triggers, scripts and regions use this sound", onclick: () => void this.w3.commands.execute("w3.sounds.findUsages").catch(this.failed) }, "Find usages…"),
        h("button", { title: "Save this sound's file to a file of your own", onclick: () => void this.exportCurrent().catch(this.failed) }, "Export…"),
        ...(this.editable ? [h("button", { title: "Put a sound file from disk in this sound's place in the map", onclick: () => void this.replaceCurrent().catch(this.failed) }, "Replace Internal Sound…"), h("button", { onclick: () => this.remove(s) }, "Delete")] : [])),
      row("Name", "gg_snd_", name),
      row("File", text(s.file, (v) => set(() => { s.file = v.trim(); if (s.assetFile) s.assetFile = s.file; })),
        ...(this.editable && this.selectedFile ? [h("button", { title: "Use the file selected on the left", onclick: () => set(() => { s.file = this.selectedFile!.path.replace(/\\/g, "/"); if (s.assetFile) s.assetFile = s.file; this.renderDetail(); }) }, "Use selected file")] : [])),
    ];
    if (labelled) parts.push(h("p.muted.snd-note", {}, `Plays the game's sound label "${s.assetLabel}": empty fields use the label's values.`));
    if (!music) {
      parts.push(
        row("Effect", select(s.eaxEffect, this.game?.effects ?? [], (v) => set(() => { s.eaxEffect = v; }))),
        row("Channel", labelled
          ? select(String(s.channel), [["-1", "(label's channel)"], ...channels], (v) => set(() => { s.channel = Number(v); }))
          : select(String(s.channel), channels, (v) => set(() => { s.channel = Number(v); }))),
        row("Options", flag(LOOPING, "Looping"), flag(THREE_D, "3D sound"), flag(STOP_OUT_OF_RANGE, "Stop when out of range"),
          flag(IMPORTED, "Flag 0x10", "Set on imported sounds by the World Editor; meaning not confirmed")),
      );
    }
    parts.push(
      row("Volume", num("volume", "Volume", { unset: -1, ...SOUND_LIMITS.volume, kind: "i32", hint: labelled ? "label" : "default" }), h("span.muted", {}, " 0–127")),
      row("Fade in / out rate", num("fadeInRate", "Fade in rate", { ...(music ? {} : SOUND_LIMITS.fadeInRate), kind: "u32" }), " / ", num("fadeOutRate", "Fade out rate", { ...(music ? {} : SOUND_LIMITS.fadeOutRate), kind: "u32" })),
    );
    if (!music) {
      const unsetHint = labelled ? "label" : "default";
      parts.push(
        row("Pitch", num("pitch", "Pitch", { unset: UNSET, ...SOUND_LIMITS.pitch, kind: "f32", hint: unsetHint }), " variance ", num("pitchVariance", "Pitch variance", { unset: UNSET, min: 0, kind: "f32", hint: unsetHint })),
        row("Priority", num("priority", "Priority", { unset: -1, kind: "i32", hint: unsetHint })),
      );
      if (s.flags & THREE_D) {
        parts.push(
          h("h4", {}, "3D sound"),
          row("Distances (min / max)", num("minDistance", "Minimum distance", { unset: UNSET, ...SOUND_LIMITS.minDistance, kind: "f32", hint: unsetHint }), " / ", num("maxDistance", "Maximum distance", { unset: UNSET, ...SOUND_LIMITS.maxDistance, kind: "f32", hint: unsetHint })),
          row("Distance cutoff", num("distanceCutoff", "Distance cutoff", { unset: UNSET, ...SOUND_LIMITS.distanceCutoff, kind: "f32", hint: unsetHint })),
          row("Cone (inside / outside angle)", num("coneInside", "Inside cone angle", { unset: UNSET, min: 0, max: 360, kind: "f32", hint: unsetHint }), " / ", num("coneOutside", "Outside cone angle", { unset: UNSET, min: 0, max: 360, kind: "f32", hint: unsetHint })),
          row("Outside cone volume", num("coneOutsideVolume", "Outside cone volume", { min: -1, max: 127, kind: "i32" })),
        );
      }
      if (!ro && !s.speakerUnitType && (s.dialogueTextKey ?? -1) < 0 && !s.facialAnimationLabel && !this.dialogueOpened.has(s)) {
        parts.push(h("button.snd-add-dialogue", { title: "Give this sound a speaker, a name and a text", onclick: () => {
          this.dialogueOpened.add(s);
          this.renderDetail();
          this.detail.querySelector(".snd-dialogue-head")?.scrollIntoView({ block: "nearest" });
        } }, "Add dialogue"));
      } else if (s.speakerUnitType || (s.dialogueTextKey ?? -1) >= 0 || s.facialAnimationLabel || this.dialogueOpened.has(s)) {
        parts.push(
          h("h4.snd-dialogue-head", {}, "Dialogue"),
          row("Speaker unit type", text(s.speakerUnitType ?? "", (v) => set(() => { s.speakerUnitType = v.trim(); }), { maxLength: 4, size: 6 })),
          ...this.dialogueRows(s, ro, row),
          row("Facial animation", text(s.facialAnimationLabel ?? "", (v) => set(() => { s.facialAnimationLabel = v; })),
            text(s.facialAnimationGroupLabel ?? "", (v) => set(() => { s.facialAnimationGroupLabel = v; }), { placeholder: "group" })),
        );
      }
    }
    this.detail.replaceChildren(...parts);
  }

  /** The speaker name and the text: strings of war3map.wts, edited here (one undo step per field visit). A sound
   *  without keys gets them on the first text typed. */
  private dialogueRows(s: Sound, ro: boolean, row: (label: string, ...control: (HTMLElement | string)[]) => HTMLElement): HTMLElement[] {
    const strings = this.strings;
    const keyNote = (key: number | undefined) => h("small.muted.snd-key", { title: "Stored in war3map.wts" },
      (key ?? -1) >= 0 ? `string table · TRIGSTR_${key}${strings && !strings.has(key) ? " (not in the table yet)" : ""}` : "string table · made on the first text");
    if (!strings) {
      return [row("Speaker name / text", h("span.muted", {}, `TRIGSTR_${s.speakerNameKey} · TRIGSTR_${s.dialogueTextKey}: war3map.wts can't be read (${this.stringsError ?? "unknown"})`))];
    }
    const field = (which: "speaker" | "text") => {
      const key = () => (which === "text" ? s.dialogueTextKey : s.speakerNameKey);
      const apply = (refs: Iterable<number>) => {
        // Closed, or the sound gone (undo), while the map's references were read: nothing is done.
        if (this.disposed || !this.doc.sounds.includes(s)) return;
        if (!setDialogueString(s, which, typed, strings, this.doc.sounds, refs)) return;
        this.changed();
        this.renderDetail();
      };
      /** What the box holds, as the text to store (the map's text encoding: a line nobody changed keeps its bytes). */
      let typed = "";
      const onchange = () => {
        try {
          typed = this.codec.store(control.value, stored);
        } catch (e) {
          if (!(e instanceof UnencodableError)) throw e;
          // What was typed stays in the box to be corrected; the text keeps what it had.
          control.classList.add("invalid");
          void this.w3.window.showError(e.message);
          return;
        }
        control.classList.remove("invalid");
        // Keys are only made for a sound without them; then after every TRIGSTR number the map's files refer to.
        if ((key() ?? -1) >= 0 || typed === "") { apply([]); return; }
        if (!this.otherRefs) return;
        this.otherRefs.then(apply, (e) => void this.w3.window.showError(
          `No dialogue strings were made: the TRIGSTR references in the map's files couldn't be read (${errorText(e)}). Reopen the Sound Editor once they can be.`));
      };
      // A sound without a key shows the w3s file's own text until the first edit makes the keys.
      // As stored (line ends as a box has them), and as shown in the map's text encoding.
      const stored = ((key() ?? -1) < 0 ? (which === "text" ? s.dialogueText : s.speakerName) ?? "" : strings.text(key())).replace(/\r\n/g, "\n");
      const shown = this.codec.show(stored);
      const control: HTMLInputElement | HTMLTextAreaElement = which === "text"
        ? h("textarea.snd-dialogue-text", { value: shown, readOnly: ro, rows: 3, onchange })
        : h("input.snd-speaker-name", { type: "text", value: shown, readOnly: ro, onchange });
      // The dialogue text and the speaker name are shown to the player (subtitles): colour tools, committed on each use.
      return h("div.form-stack", {}, ro ? control : withColorTools(control, { commit: true, context: "dialogue" }), keyNote(key()));
    };
    return [row("Speaker name", field("speaker")), row("Text", field("text"))];
  }
}
