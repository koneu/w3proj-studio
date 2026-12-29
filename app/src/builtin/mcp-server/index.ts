// The app's side of the MCP server: passes requests from the pipe (see src-tauri/src/mcp.rs) to
// w3.mcp, and has the tools about the project itself. What other parts of the editor can do,
// they offer themselves: a terrain screenshot comes from the Terrain Viewer's extension.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { projectPath } from "../../extensions/mcp";
import { MCP_EDITS_SERVICE, type McpEditsService } from "../../extensions/services";
import { h } from "../../workbench/dom";
import { editablePath, EditLog } from "./edits";
import { saveReport } from "./saveReport";
import { GUIDES, guideTemplate, hasRules, isTopic, layoutIdea, meleePart, MELEE_SUMMARY, MELEE_TOPICS, ownTopics, parseOwnGuide, rulesTemplate, withOwnRules } from "./guides";
import { isTerrainText, w3eFromText } from "../../lib/terrain/w3etext";
import { readTextFile, writeTextFile, wtsStrayLines } from "../../lib/formats/wts";
import { isNotFoundError } from "../../lib/oserror";
import { joinPath } from "../../lib/paths";
import { projectOpening } from "../../lib/formats/mapdoc";
import { checkpointIfOn } from "../../lib/checkpoint";
import { resizeHistory } from "../../lib/terrain/resizeundo";
import { isWaiPath, waiFromText, waiToText } from "../../lib/ai/waitext";
import { SCRIPT_FILES, SCRIPT_INPUTS, SCRIPT_STAMP } from "../../lib/script/guard";

/** One read_file answer; `offset` gets the rest. */
const READ_LIMIT = 200_000;

interface ClientInfo { id: string; name: string; path: string; found: boolean; configured: boolean }
interface SetupResult { path: string; changed: boolean; backup: string | null }

export function activate(w3: W3Api, ctx: ExtensionContext) {
  const status = w3.statusBar.add({ id: "w3.mcp.status", text: "", command: "w3.mcp.toggle", align: "right", tooltip: "MCP server is on: AI clients on this computer can use the open project. Click to turn it off." });
  const enabled = () => w3.settings.get<boolean>("mcp.enabled", false) === true;

  /** Opens or closes the pipe to match the setting. */
  const apply = async () => {
    const on = enabled();
    try {
      await w3.backend.invoke("mcp_serve", { enabled: on });
      status.text = on ? "MCP" : "";
    } catch (e) {
      status.text = "";
      void w3.window.showError(`MCP server: ${e}`);
    }
  };

  const open = () => {
    const project = w3.workspace.project();
    if (!project) throw new Error("No project is open in W3Proj Studio.");
    return project;
  };

  const out = w3.output.channel("MCP");
  const log = new EditLog({
    // A string table as lossless text (lib/formats/wts readWts): one in an old code page can be edited and undone too.
    // An AI Editor file is binary: the list holds it as a text of its bytes (lib/ai/waitext.ts).
    read: (path) => (isWaiPath(path) ? w3.workspace.readBytes(path).then(waiToText) : readTextFile(w3.workspace, path)).catch(async (e) => {
      // Absent only when the whole list lacks it: a file not listed yet (right after an open) that can't be read
      // isn't a new one, and would be written over. Nor is one the list never has (.w3proj/) that fails for another
      // reason than not being there.
      await w3.workspace.filesReady();
      if (!isNotFoundError(e) || w3.workspace.files().some((f) => f.path.toLowerCase() === path.toLowerCase())) throw e;
      return null;
    }),
    write: async (path, text) => {
      const isNew = !w3.workspace.files().some((f) => f.path.toLowerCase() === path.toLowerCase());
      if (text === null) await w3.workspace.delete(path);
      else if (isWaiPath(path)) await w3.workspace.writeBytes(path, waiFromText(text));
      else await writeTextFile(w3.workspace, path, text);
      if (isNew || text === null) await w3.workspace.refresh();
    },
    unsaved: () => w3.editors.unsavedPaths(),
    saveViewOnly: () => w3.editors.saveViewOnly(),
    checkpoint: () => checkpointIfOn(w3, "The first AI edit of this project").then(() => undefined),
    log: (line) => out.append(line),
    // The map script is regenerated after a save of what it's made from: undo puts back the script it replaced.
    derived: (changed) => (changed.some((p) => SCRIPT_INPUTS.test(p)) ? [...SCRIPT_FILES, SCRIPT_STAMP] : []),
    // (The Map Script extension can be off.)
    settle: () => w3.commands.execute("w3.script.settle").then(() => {}, () => {}),
    // A map resize (or its undo) rewrites the map's files and reopens the terrain editor on them: an edit among its
    // writes would be lost, or put the old size back.
    busy: () => (resizeHistory.busy ? "the map is being resized (Map Size, or its undo or redo); try again when that is done." : null),
    // read and write go to whatever project is open: an edit started in another writes nothing more.
    opening: () => projectOpening(w3.workspace.project()),
  });
  // Only this part changes with an edit: redrawing the view would flash everything else in it.
  /** Where a user's rules for a guide are, whether or not they exist yet. */
  const rulesPath = async (topic: string) => joinPath((await w3.backend.invoke<{ user_guides: string }>("app_paths")).user_guides, `${topic}.md`);
  const readRules = async (topic: string) => {
    const path = await rulesPath(topic);
    if (!(await w3.backend.invoke<boolean>("fs_exists", { path }))) return "";
    return w3.backend.invoke<string>("fs_read_text", { path }).catch(() => "");
  };

  /** The guides a user added to the folder. It doesn't exist until the first one's there. */
  const listOwnGuides = async () => {
    const { user_guides: folder } = await w3.backend.invoke<{ user_guides: string }>("app_paths");
    if (!(await w3.backend.invoke<boolean>("fs_exists", { path: folder }))) return [];
    return ownTopics(await w3.backend.invoke<string[]>("fs_list_tree", { path: folder }).catch(() => []), folder);
  };
  const failed = (work: () => Promise<void>) => () => void work().catch((e) => w3.window.showError(String(e)));

  const guideList = h("div");
  /** The latest listing: an older one that finishes later doesn't replace it. */
  let guidesRun = 0;
  const showGuides = async () => {
    const run = ++guidesRun;
    const rows =await Promise.all(Object.keys(GUIDES).map(async (topic) => {
      const own = hasRules(await readRules(topic));
      const edit = async () => {
        const path = await rulesPath(topic);
        if (!(await w3.backend.invoke<boolean>("fs_exists", { path }))) await w3.backend.invoke("fs_write_text", { path, text: rulesTemplate(topic) });
        await w3.editors.open(path, "w3.textEditor");
      };
      const reset = async () => {
        if (!(await w3.window.confirm(`Delete your own rules for the ${topic} guide?`, "Delete rules", 20_000))) return;
        await w3.backend.invoke("guide_remove", { topic });
        await showGuides();
      };
      return h("div.ext-item", {},
        h("div.ext-desc", {}, `${topic}: ${own ? "built-in, with your rules" : "built-in"}`),
        h("div.ext-actions", {},
          h("button", { onclick: () => void edit().catch((e) => w3.window.showError(String(e))) }, own ? "Edit my rules" : "Add my rules"),
          ...(own ? [h("button", { onclick: () => void reset().catch((e) => w3.window.showError(String(e))) }, "Reset")] : [])));
    }));
    const ownRows = (await listOwnGuides()).map((topic) => h("div.ext-item", {},
      h("div.ext-desc", {}, `${topic}: yours`),
      h("div.ext-actions", {},
        h("button", { onclick: failed(async () => { await w3.editors.open(await rulesPath(topic), "w3.textEditor"); }) }, "Edit"),
        h("button", { onclick: failed(async () => {
          if (!(await w3.window.confirm(`Delete your ${topic} guide?`, "Delete guide", 20_000))) return;
          await w3.backend.invoke("guide_remove", { topic });
          await showGuides();
        }) }, "Delete"))));
    const add = failed(async () => {
      const topic = (await w3.window.inputBox({ prompt: "What's the guide about? One or a few words: the AI asks for it by this name.", placeholder: "pathing" }))?.trim();
      if (!topic) return;
      if (!isTopic(topic)) throw new Error("A guide's name can have letters, digits, spaces, - and _.");
      const path = await rulesPath(topic);
      if (!(await w3.backend.invoke<boolean>("fs_exists", { path }))) await w3.backend.invoke("fs_write_text", { path, text: guideTemplate(topic) });
      await w3.editors.open(path, "w3.textEditor");
      await showGuides();
    });
    const openFolder = failed(async () => {
      const { user_guides: folder } = await w3.backend.invoke<{ user_guides: string }>("app_paths");
      await w3.window.showInfo(`Guides are .md files in ${folder}`);
    });
    if (run !== guidesRun) return;
    guideList.replaceChildren(h("div.ext-section-title", {}, "GUIDES"),
      h("div.ext-desc.ext-formats-hint", {}, "Guides tell the AI how to do a job well. Your rules are added to a guide, and win where they disagree."), ...rows, ...ownRows,
      h("div.ext-item", {}, h("div.ext-actions", {}, h("button", { onclick: add }, "New guide"), h("button", { onclick: openFolder }, "Where are they?"))));
  };

  const editList = h("div");
  const showEdits = () => {
    const past = log.history(), canUndo = log.list().at(-1);
    editList.replaceChildren(
      h("div.ext-section-title", {}, "AI EDITS"),
      ...(past.length ? past.slice(0, 6).map((e) => h(`div.ext-desc.ai-edit${e.undone ? ".undone" : ""}`, { title: e.title }, e.title, e.undone ? h("small.muted", {}, " undone") : null)) : [h("div.view-empty", {}, "None yet.")]),
      ...(past.length > 6 ? [h("div.ext-desc.ai-edit.muted", {}, `and ${past.length - 6} earlier`)] : []),
      ...(canUndo ? [h("div.ext-item", {}, h("div.ext-actions", {}, h("button", { onclick: () => void w3.commands.execute("w3.mcp.undo").catch((e) => w3.window.showError(String(e))) }, `Undo "${canUndo.title}"`)))] : []));
  };
  log.onChange = showEdits;
  /** The project opening the log's edits belong to: the same folder opened again (an import over it) starts anew too. */
  let opening = projectOpening(w3.workspace.project());

  const setting = (key: string) => w3.settings.get<boolean>(key, false) === true;
  /** What's going on, for an AI that can't see the window. Never fails: it's how to find out. */
  const appState = () => {
    const project = w3.workspace.project(), unsaved = w3.editors.unsavedPaths();
    return {
      project: project ? { name: project.name, folder: project.root, files: w3.workspace.files().length } : null,
      activeFile: w3.editors.activePath(), unsaved,
      may: { edit: setting("mcp.writeTools"), save: setting("mcp.saveTool") },
      ...(setting("mcp.ignoreUndoSteps") ? { undo: "The user doesn't need undo steps for this work: don't plan around them." } : {}),
      undoableEdits: log.list().length,
      // A client that stopped halfway leaves one open: its edits still undo as one.
      ...(log.openGroup ? { openGroup: log.openGroup } : {}),
      ...(unsaved.length ? { note: "Reading tools see the last save, not these changes, and edits are refused until they're saved." } : {}),
    };
  };

  const undo = async () => {
    const title = await log.undo();
    return title ? `Undone: ${title}` : "There's no AI edit to undo.";
  };

  /** Writes into another program's configuration, so it asks first, naming the file. */
  const trySetup = async (client: ClientInfo) => {
    const write = "Add it";
    // Not found: nothing would be written, so there's nothing to ask, only the reason to give.
    const asked = client.found ? await w3.window.showWarning(`Add W3Proj Studio to ${client.name}? This changes ${client.path}, and keeps the old file next to it as a backup.`, write, "Cancel") : write;
    if (asked !== write) return;
    try {
      const done = await w3.backend.invoke<SetupResult>("mcp_client_setup", { id: client.id });
      void w3.window.showInfo(done.changed ? `Added to ${client.name}. Restart it to see the tools.` : `${client.name} is already set up.`);
    } catch (e) {
      void w3.window.showError(`Couldn't set up ${client.name}: ${e}`);
    }
    w3.views.refresh("w3.mcp.status");
  };

  const clientRow = (client: ClientInfo) => h("div.ext-item", { title: client.path },
    h("div.ext-title", {}, h("strong", {}, client.name)),
    h("div.ext-desc", {}, client.configured ? "Set up. Restart it if the tools don't show." : client.found ? "Found, not set up yet." : "Not found in the usual place."),
    h("div.ext-actions", {}, h("button", { onclick: () => void trySetup(client) }, `Try to set up for ${client.name}`)));

  ctx.subscriptions.push(
    w3.views.register("w3.mcp.status", {
      render(el) {
        const on = enabled(), writing = setting("mcp.writeTools"), saving = setting("mcp.saveTool"), loose = setting("mcp.ignoreUndoSteps");
        const asks = (key: string) => w3.settings.get<boolean>(key, true) !== false;
        /** A big change an AI asks about first, unless the user would rather it didn't. */
        const askRow = (key: string, what: string, after = ", after a checkpoint") => h("div.ext-item", {},
          h("div.ext-desc", {}, asks(key) ? `AI tools ask you before ${what}.` : `AI tools can go ahead with ${what}${after}.`),
          h("div.ext-actions", {}, h("button", { onclick: () => void w3.settings.set(key, !asks(key)) }, asks(key) ? "Stop asking" : "Ask first")));
        showEdits();
        void showGuides().catch(() => {});
        el.append(
          h("div.ext-item", {},
            h("div.ext-desc", {}, on ? "On: AI clients on this computer can use the open project." : "Off: AI clients can't reach this app."),
            h("div.ext-actions", {},
              h("button", { onclick: () => void w3.commands.execute("w3.mcp.toggle") }, on ? "Turn off" : "Turn on"),
              h("button", { onclick: () => void w3.commands.execute("w3.mcp.copySetup").catch((e) => w3.window.showError(String(e))) }, "Copy client setup"))),
          h("div.ext-item", {},
            h("div.ext-desc", {}, writing ? "AI tools may change this project. Each change can be undone." : "AI tools can only read this project."),
            h("div.ext-actions", {}, h("button", { onclick: () => void w3.settings.set("mcp.writeTools", !writing) }, writing ? "Read only" : "Allow edits"))),
          ...(writing ? [h("div.ext-item", {},
            h("div.ext-desc", {}, saving ? "AI tools may save everything unsaved, your own work too." : "AI tools ask you to save."),
            h("div.ext-actions", {}, h("button", { onclick: () => void w3.settings.set("mcp.saveTool", !saving) }, saving ? "Stop saving" : "Allow saving")))] : []),
          ...(writing ? [h("div.ext-item", {},
            h("div.ext-desc", {}, loose ? "AI tools work however is quickest, without planning around undo steps." : "AI tools group their work into undo steps."),
            h("div.ext-actions", {}, h("button", { onclick: () => void w3.settings.set("mcp.ignoreUndoSteps", !loose) }, loose ? "Keep undo steps" : "Don't care about undo")))] : []),
          ...(writing ? [askRow("mcp.confirmTileset", "changing the tileset"), askRow("mcp.confirmResize", "resizing the map"), askRow("mcp.confirmImport", "importing a file from this computer", ", any file you can read")] : []),
          ...(writing ? [editList] : []),
          guideList,
          h("div.ext-section-title", {}, "CLIENTS"),
          h("div.ext-desc.ext-formats-hint", {}, "Looks where a standard installation keeps its settings, so this can fail. Copy client setup always works."));
        const clients = h("div", {}, h("div.view-empty", {}, "Looking…"));
        el.append(clients, h("div.ext-section-title", {}, "TOOLS"),
          h("div", {}, ...w3.mcp.list().map((t) => h("div.ext-item", {}, h("div.ext-title", {}, h("code", {}, t.name)), h("div.ext-desc", {}, t.description)))));
        w3.backend.invoke<ClientInfo[]>("mcp_clients").then((list) => clients.replaceChildren(...list.map(clientRow)),
          (e) => clients.replaceChildren(h("div.view-error", {}, String(e))));
      },
      // A guide dropped into the folder by another program shows when the view is shown again.
      shown: () => void showGuides().catch(() => {}),
    }),
    w3.services.provide<McpEditsService>(MCP_EDITS_SERVICE, {
      edit: (title, change, follow, startedIn) => log.edit(title, change, follow, startedIn),
      editRecord: (title, change, follow, startedIn, opts) => log.editRecord(title, change, follow, startedIn, opts),
      newest: () => log.newest(),
      undoEdit: (id, opts) => log.undo(id, opts),
    }),
    w3.workspace.onDidChange(() => {
      const now = projectOpening(w3.workspace.project());
      if (now !== opening) { opening = now; void log.reset(); }
    }),
    w3.commands.register("w3.mcp.undo", async () => { void w3.window.showInfo(await undo()); }),
    w3.mcp.registerTool("read_guide", async ({ topic }) => {
      const own = await listOwnGuides().catch(() => []);
      const ownGuide = async (name: string) => parseOwnGuide(await readRules(name));
      if (topic === undefined) {
        const mine = await Promise.all(own.map(async (name) => ({ topic: name, about: (await ownGuide(name)).summary, fromTheUser: true })));
        return [...Object.entries(GUIDES).map(([name, guide]) => ({ topic: name, about: guide.summary, ...(name === "melee" ? { parts: MELEE_TOPICS } : {}) })), ...mine];
      }
      const wanted = typeof topic === "string" ? topic.trim() : "";
      const mine = own.find((name) => name.toLowerCase() === wanted.toLowerCase());
      if (mine) return (await ownGuide(mine)).text;
      const part = meleePart(wanted);
      if (part !== null) return withOwnRules(part, await readRules("melee"));
      const guide = GUIDES[wanted];
      if (!guide) throw new Error(`There's no guide on "${String(topic)}". There are: ${[...Object.keys(GUIDES), ...MELEE_TOPICS, ...own].join(", ")}.`);
      return withOwnRules(wanted === "melee" ? MELEE_SUMMARY + layoutIdea(Math.random) : guide.text, await readRules(wanted));
    }),
    w3.mcp.registerTool("list_edits", () => log.list().map((e) => ({ title: e.title, at: new Date(e.at).toISOString(), files: e.files.map((f) => f.path) }))),
    w3.mcp.registerTool("undo_last_edit", undo),
    w3.mcp.registerTool("edit_text_file", async ({ path, find, replace }) => {
      open();
      if (typeof path !== "string" || typeof find !== "string" || typeof replace !== "string" || !find) throw new Error("edit_text_file needs path, find and replace.");
      const file = editablePath(path);
      await log.edit(`Edit ${file}`, async (read) => {
        const text = await read(file);
        if (text === null) throw new Error(`There's no ${file}.`);
        const times = text.split(find).length - 1;
        if (times !== 1) throw new Error(`That text occurs ${times} times in ${file}. It must occur exactly once.`);
        const next = text.replace(find, () => replace);
        // A string table: a "}" ends its string there, and the rest would land outside every string, where the game
        // drops it.
        if (/\.wts$/i.test(file)) {
          const stray = wtsStrayLines(next);
          if (stray.length > wtsStrayLines(text).length) {
            throw new Error(`Not changed: that leaves text outside every string of ${file} (line ${stray.map((s) => s.line).join(", ")}). `
              + "The first \"}\" in a string's text ends the string, wherever it is in its line, and the game drops the rest of it: "
              + "a text of the string table can't hold a \"}\".");
          }
        }
        if (isTerrainText(file)) {
          // Throws if it isn't terrain any more: better now than when the map is packed.
          w3eFromText(next);
          return [{ path: file, text: next }];
        }
        // JSON forms are packed later: broken ones must not get that far.
        if (/\.json$/i.test(file)) {
          const objects = /\.w3[utabdhq]\.json$/i.test(file);
          const clean = await w3.backend.invoke<string>(objects ? "objects_canonicalize" : "codec_canonicalize", objects ? { name: file, text: next } : { root: open().root, path: file, text: next });
          return [{ path: file, text: clean }];
        }
        return [{ path: file, text: next }];
      });
      return isTerrainText(file)
        ? `Changed ${file}. Objects, pathing, shadows and the minimap don't follow an edit like this: use rebuild_map after it.`
        : `Changed ${file}.`;
    }),
    w3.commands.register("w3.mcp.toggle", async () => {
      await w3.settings.set("mcp.enabled", !enabled());
    }),
    w3.commands.register("w3.mcp.copySetup", async () => {
      const bridge = await w3.backend.invoke<string | null>("mcp_bridge_path");
      if (!bridge) throw new Error("There's no w3proj.exe next to this program, or it's from before MCP. Build it with: cargo build --release -p w3proj-cli");
      await navigator.clipboard.writeText(JSON.stringify({ mcpServers: { w3proj: { command: bridge, args: ["mcp"] } } }, null, 2));
      void w3.window.showInfo("Copied the MCP client setup. Paste it into your client's configuration.");
    }),
    // Rules are saved outside the project too; a saved file is the cue to look.
    w3.workspace.onDidSave((path) => { if (/\.md$/i.test(path)) void showGuides().catch(() => {}); }),
    // ... and so is the window coming back: a guide written by another program (the folder is outside the project,
    // so no file event tells).
    (() => {
      const onFocus = () => { if (guideList.isConnected) void showGuides().catch(() => {}); };
      window.addEventListener("focus", onFocus);
      // ... and so is a slow look while the panel is on screen: nothing tells when a program writes there, and the
      // window may never lose or regain the focus.
      const timer = window.setInterval(() => { if (guideList.isConnected && guideList.offsetParent !== null && !document.hidden) void showGuides().catch(() => {}); }, 3000);
      return { dispose: () => { window.removeEventListener("focus", onFocus); window.clearInterval(timer); } };
    })(),
    w3.settings.onDidChange((key) => {
      if (key === "mcp.enabled") void apply();
      if (key.startsWith("mcp.")) w3.views.refresh("w3.mcp.status");
    }),

    w3.mcp.registerTool("project_info", appState),
    w3.mcp.registerTool("studio_status", appState),
    w3.mcp.registerTool("save_project", async () => {
      const before = w3.editors.unsavedPaths();
      const saved = await w3.editors.saveAll();
      // The map's pathing, shadows and minimap follow a tool's terrain edit a few seconds later: saved means they are in.
      await w3.commands.execute("w3.terrain.settle").catch(() => {});
      return saveReport(before, saved, w3.editors.unsavedPaths());
    }),
    w3.mcp.registerTool("begin_edit", async ({ title }) => {
      if (typeof title !== "string" || !title.trim()) throw new Error("begin_edit needs a title.");
      open();
      await log.beginGroup(title.trim());
      return `Until end_edit, edits count as "${title.trim()}".`;
    }),
    w3.mcp.registerTool("end_edit", async () => {
      const ended = await log.endGroup();
      return ended ? `"${ended.title}" is one edit now, with ${ended.files} file${ended.files === 1 ? "" : "s"} changed.` : "No group was open.";
    }),
    w3.mcp.registerTool("list_files", ({ filter, limit }) => {
      open();
      const text = typeof filter === "string" ? filter.toLowerCase() : "";
      const found = w3.workspace.files().filter((f) => f.path.toLowerCase().includes(text));
      const most = typeof limit === "number" && limit > 0 ? limit : 500;
      return { total: found.length, files: found.slice(0, most).map((f) => ({ path: f.path, size: f.size })) };
    }),
    w3.mcp.registerTool("read_file", async ({ path, offset }) => {
      open();
      if (typeof path !== "string") throw new Error("read_file needs a path.");
      const file = projectPath(path);
      const text = await readTextFile(w3.workspace, file).catch((e) => {
        throw new Error(e?.name === "NotUtf8Error" ? `${file} is a binary file.` : `Can't read ${file}: ${e}`);
      });
      const start = typeof offset === "number" && offset > 0 ? offset : 0;
      const part = text.slice(start, start + READ_LIMIT);
      const rest = text.length - start - part.length;
      return rest > 0 ? `${part}\n\n[${rest} more characters: read on with offset ${start + part.length}]` : part;
    }),
  );

  // Disabled (Extensions view), the pipe closes: no client waits on requests nobody answers.
  ctx.subscriptions.push({ dispose: () => void w3.backend.invoke("mcp_serve", { enabled: false }).catch(() => {}) });
  // Requests only arrive once the pipe is open, so the listener comes first.
  void w3.backend.listen<{ key: number; message: string }>("w3://mcp-request", ({ key, message }) => {
    // What a long tool says before its answer (notifications/progress) goes out on the same connection, ahead of it.
    const notify = (line: string) => void w3.backend.invoke("mcp_progress", { key, message: line }).catch(() => {});
    void w3.mcp.handle(message, notify).then((reply) => w3.backend.invoke("mcp_respond", { key, message: reply }));
  }).then((listener) => { ctx.subscriptions.push(listener); return apply(); });
}

export function deactivate() {}
