// Checkpoints: while a project has saved changes it's packed into build/checkpoints every few
// minutes (git-ignored, like all of build/), so a bug or a slip costs minutes at worst, also in
// projects without git. Unsaved edits aren't included: saving them behind the user's back would
// run everything that follows a save (the map script, for one).

import type { ExtensionContext, ProjectInfo, W3Api } from "../../extensions/api";
import { joinPath } from "../../lib/paths";
import { errorText, orNullIfMissing } from "../../lib/oserror";
import { checkpointErrorText } from "./errortext";
import { formatBytes, h } from "../../workbench/dom";
import { changesBetween, changeSummary, checkpointName, checkpointState, COMPLETE, EXTRA, extrasOf, fingerprint, inCheckpoint, isExtra, newestFirst, recoveredOf, toPrune, type Changes, type Manifest } from "./checkpoints";
import { isFilesProject } from "../../lib/projectkind";

const FOLDER = "build/checkpoints";
/** The checkpoint folder of a project, or a checkpoint in it. */
const inFolder = (root: string, name = "") => joinPath(root, FOLDER, name);
/** How often the state is looked at; the setting decides when a checkpoint is made. */
const POLL = 20_000;

const VIEW = "w3.checkpoints.list";
/** Where a checkpoint is unpacked to read its files: `SCRATCH` for its fingerprints (emptied again at once), `COMPARE`
 *  for the one Compare shows: the checkpoint in `THEN`, the project as it is packed now in `NOW` (both unpacked the same
 *  way, so files are in the same layout whatever the project's own: the diffs read these; replaced by the next Compare).
 *  All below build/ (not part of the project's files). */
const SCRATCH = "build/checkpoints/.scratch", COMPARE = "build/checkpoints/.compare";
const THEN = `${COMPARE}/checkpoint`, NOW = `${COMPARE}/now`;
/** What the diff editor of Source Control (w3.diff) opens to show a file of two folders of the project side by side. */
const diffOf = (path: string) => `w3:diff:@dir=${THEN}|${NOW}|${path}`;

export function activate(w3: W3Api, ctx: ExtensionContext) {
  const out = w3.output.channel("Project");
  const redraw = () => w3.views.refresh(VIEW);
  /** The checkpoint being made, if one is. */
  let running: Promise<string> | null = null;
  /** The last checkpoint's file: names go by the second, and a second one in the same second waits for the next. */
  let last = "";
  /** Checkpoints being restored ("root|name", how many restores of it run): no pruning removes them meanwhile. */
  const restoring = new Map<string, number>();
  /** Set by "Don't show again this session" on the warning that automatic checkpoints fail. */
  let muted = false;
  /** That warning is on the screen: it stays until it is answered, so another one would only pile up below it. */
  let warned = false;
  /** The last automatic checkpoint that failed: the next try waits the interval, as after one that was made. */
  let failedLast: { root: string; at: number } | null = null;

  /** What is in the checkpoint folder; none when there is no folder yet. One that can't be read throws: taken for empty, a
   *  restore said the checkpoint kept no .w3proj/, and an automatic checkpoint was due at every look. */
  const list = async (root: string): Promise<string[]> => {
    try {
      return (await orNullIfMissing(w3.workspace.listFolder(inFolder(root)))) ?? [];
    } catch (e) {
      throw new Error(`the checkpoints in ${FOLDER} can't be listed (${errorText(e)})`);
    }
  };

  /** The files of the project that a checkpoint keeps beside its pack (isExtra), as paths of the project. A folder that is
   *  absent has none; one that can't be read is an error, never "none": a checkpoint that took it for empty would
   *  later restore by deleting what is there. */
  const projectExtras = async (root: string): Promise<string[]> => {
    const found: string[] = [];
    for (const dir of [".w3proj", "unnamed", "maps"]) {
      const at = joinPath(root, dir);
      if (!(await w3.workspace.exists(at))) continue;
      for (const f of await w3.workspace.listFolder(at)) if (isExtra(`${dir}/${f}`)) found.push(`${dir}/${f}`);
    }
    return found;
  };
  const extraDir = (root: string, name: string) => inFolder(root, `${name}${EXTRA}`);
  const removeExtras = async (root: string, name: string) => {
    const prefix = `${name}${EXTRA}/`;
    for (const n of (await list(root)).filter((x) => x.startsWith(prefix))) {
      await w3.backend.invoke("fs_delete", { root, path: inFolder(root, n) });
    }
  };

  /** Pathing, shadows and the minimap still due from a terrain edit belong in a checkpoint. A failure never stops one. */
  const settle = () => w3.commands.execute("w3.terrain.settle").catch(() => {});

  const pack = async (project: ProjectInfo, settleFirst: boolean): Promise<string> => {
    if (settleFirst) await settle();
    // A loop, not one wait: a timer that fires early or a clock set back must not give the name again.
    let name = checkpointName(project.default_output, new Date());
    while (`${project.root}|${name}` === last) {
      await new Promise((r) => setTimeout(r, 1000 - new Date().getMilliseconds() + 5));
      name = checkpointName(project.default_output, new Date());
    }
    last = `${project.root}|${name}`;
    const target = inFolder(project.root, name);
    await w3.backend.invoke("project_pack", { root: project.root, output: target }).catch((e) => { throw new Error(checkpointErrorText(e, name)); });
    // Beside the pack: what it can't hold. Without them it isn't a checkpoint of the whole state, so it goes again.
    try {
      for (const f of await projectExtras(project.root)) {
        await w3.backend.invoke("fs_copy", { from: joinPath(project.root, f), to: joinPath(extraDir(project.root, name), f) });
      }
      await w3.backend.invoke("fs_write_text", { path: joinPath(extraDir(project.root, name), COMPLETE), text: "" });
    } catch (e) {
      await removeExtras(project.root, name).catch(() => {});
      await w3.backend.invoke("fs_delete", { root: project.root, path: target }).catch(() => {});
      throw new Error(`${checkpointErrorText(e, name)} (.w3proj/ and unnamed/ couldn't be kept with it)`);
    }
    const keep = w3.settings.get<number>("checkpoints.keep") ?? 10;
    // A checkpoint being restored stays, however old: it's read after this one is made.
    // Recovered ones count like the others (oldest first, by their name's time or their file's last write).
    // The new one is made: a folder that can't be listed only leaves the old ones.
    const names = await list(project.root).catch((e) => { out.append(`no old checkpoint was removed: ${errorText(e)}`); return [] as string[]; });
    const strays = new Map((await recoveredList(project.root, names)).map((c) => [c.name, c.known ? c.time : null] as const));
    const old = toPrune(names, keep, (n) => strays.get(n) ?? null).filter((f) => !restoring.has(`${project.root}|${f}`));
    let removed = 0;
    // The project may have been changed meanwhile: its own root, not the current one. The new
    // checkpoint exists already, so an old one that can't go is only said.
    for (const f of old) {
      try {
        await w3.backend.invoke("fs_delete", { root: project.root, path: inFolder(project.root, f) });
        await removeExtras(project.root, f);
        removed++;
      } catch (e) {
        out.append(`checkpoint ${f} couldn't be removed: ${checkpointErrorText(e, f)}`);
      }
    }
    redraw();
    out.append(`checkpoint ${name}${removed ? ` (${removed} old one${removed === 1 ? "" : "s"} removed)` : ""}`);
    return name;
  };

  /** Packs `project` as it is on disk; the file's name. One at a time: while one is being made, this
   *  waits for it and then makes its own, since the running one may have started before the caller's
   *  last read and so wouldn't hold the state the caller is about to change. `settleFirst`: the
   *  rebuild due from an edit is done before (the automatic ones don't wait for it). */
  const create = async (project: ProjectInfo, settleFirst = true): Promise<string> => {
    while (running) await running.catch(() => {});
    const job = pack(project, settleFirst);
    running = job;
    try {
      return await job;
    } finally {
      if (running === job) running = null;
    }
  };

  /** An automatic checkpoint that wasn't made is said every time (once the last warning is closed), until the user says
   *  it's enough for this session. */
  const automaticFailed = (root: string, e: unknown) => {
    failedLast = { root, at: Date.now() };
    out.append(errorText(e));
    if (muted || warned) return;
    warned = true;
    void w3.window.showWarning(`Automatic checkpoint failed: ${errorText(e)}`, "Don't show again this session")
      .then((c) => { if (c) muted = true; }, () => {})
      .finally(() => { warned = false; });
  };

  const tick = async () => {
    // Captured once: everything below is about this project, also if another one is opened meanwhile.
    const project = w3.workspace.project();
    // A files project has no map to keep checkpoints of.
    if (!project || isFilesProject(project) || running || w3.settings.get<boolean>("checkpoints.enabled") === false) return;
    const minutes = w3.settings.get<number>("checkpoints.intervalMinutes") ?? 5;
    const megabytes = w3.settings.get<number>("checkpoints.maxMegabytes") ?? 500;
    const since = failedLast?.root === project.root ? Date.now() - failedLast.at : -1;
    if (since >= 0 && since < minutes * 60_000) return;
    let names: string[] = [], unlisted: unknown = null;
    try { names = await list(project.root); } catch (e) { unlisted = e; }
    const newest = newestFirst(names)[0]?.time ?? null;
    // files() is the open project's: if that's another one now, this look is void. A checkpoint asked
    // for meanwhile is as good as this one.
    if (w3.workspace.project()?.root !== project.root || running) return;
    // When the last one was made can't be told: one at every look would fill the disk, as none is pruned either.
    if (unlisted !== null) { automaticFailed(project.root, unlisted); return; }
    if (checkpointState(w3.workspace.files(), newest, Date.now(), minutes * 60_000, megabytes * 1024 * 1024) !== "due") return;
    await create(project, false).catch((e) => automaticFailed(project.root, e));
  };

  /** Puts `.w3proj/` and `unnamed/` back as the checkpoint kept them: what the project has now and the checkpoint doesn't
   *  is removed, the rest overwritten. `names`: the checkpoint folder's. Null when done, else a note (an older checkpoint
   *  kept none: they stay as they are). */
  const restoreExtras = async (root: string, name: string, names: string[]): Promise<string | null> => {
    const kept = extrasOf(names, name);
    if (!kept.complete) return ".w3proj/ and unnamed/ were left as they are: this checkpoint was made before checkpoints kept them.";
    const now = await projectExtras(root);
    for (const f of now.filter((x) => !kept.files.includes(x))) await w3.backend.invoke("fs_delete", { root, path: joinPath(root, f) });
    for (const f of kept.files) await w3.backend.invoke("fs_copy", { from: joinPath(extraDir(root, name), f), to: joinPath(root, f) });
    return null;
  };

  /** Replaces the project's map files with a checkpoint's (and `.w3proj/`, `unnamed/`); what's there now is kept as one
   *  first. A note for the user when something wasn't brought back, else null. */
  const restore = async (project: ProjectInfo, name: string): Promise<string | null> => {
    // The editors closed after a question: the user may have opened another project meanwhile.
    const still = () => {
      if (w3.workspace.project()?.root !== project.root) throw new Error("Not restored: another project was opened meanwhile.");
    };
    still();
    const key = `${project.root}|${name}`;
    restoring.set(key, (restoring.get(key) ?? 0) + 1);
    try {
      // Settled by the caller, before the editors closed: settling now would open the terrain editor again.
      await create(project, false);
      still();
      // What the checkpoint kept is read here, before the map's files are replaced (it isn't pruned meanwhile).
      const names = await list(project.root).catch((e) => { throw new Error(`Not restored: ${errorText(e)}. Nothing was replaced.`); });
      still();
      if (!names.includes(name)) throw new Error(`Not restored: the checkpoint ${name} is gone.`);
      // Asked already ("its files are replaced"), and what goes is in the checkpoint just made.
      await w3.commands.execute("w3.project.syncFromMap", inFolder(project.root, name), { replace: true })
        .catch((e) => { throw new Error(checkpointErrorText(e, name).replace("Checkpoint failed:", "Not restored:")); });
      still();
      return await restoreExtras(project.root, name, names).catch((e) => {
        throw new Error(`The map is restored, but .w3proj/ and unnamed/ could not be: ${e instanceof Error ? e.message : String(e)}. The checkpoint made just before holds what was there.`);
      });
    } finally {
      const n = (restoring.get(key) ?? 1) - 1;
      if (n > 0) restoring.set(key, n); else restoring.delete(key);
    }
  };

  // Recovered ones (strays an older version left) come after the regular ones, newest first: when the name carries
  // no time, the file's last write; one that can't be read about is still offered, at the end (known: false).
  const recoveredList = async (root: string, names: string[]) =>
    (await Promise.all(recoveredOf(names).map(async (c) => {
      if (c.time !== null) return { name: c.name, time: c.time, known: true };
      const stamp = await w3.backend.invoke<{ modified: number } | null>("fs_stat", { path: inFolder(root, c.name) }).catch(() => null);
      return stamp ? { name: c.name, time: stamp.modified, known: true } : { name: c.name, time: 0, known: false };
    }))).sort((a, b) => b.time - a.time);

  type Row = { name: string; time: number; known: boolean; recovered: boolean };
  /** The checkpoints of a project as the list shows them: the regular ones newest first, then the recovered ones. */
  const rows = async (root: string): Promise<Row[]> => {
    const names = await list(root);
    return [
      ...newestFirst(names).map((c) => ({ name: c.name, time: c.time, known: true, recovered: false })),
      ...(await recoveredList(root, names)).map((c) => ({ name: c.name, time: c.time, known: c.known, recovered: true })),
    ];
  };
  const labelOf = (r: Row) => (r.known ? new Date(r.time).toLocaleString() : "unknown time");
  const failed = (e: unknown) => void w3.window.showError(e instanceof Error ? e.message : String(e));

  // One unpack at a time: they share the two folders.
  let exclusiveQueue: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(job: () => Promise<T>): Promise<T> => {
    const r = exclusiveQueue.then(job, job);
    exclusiveQueue = r.catch(() => {});
    return r;
  };
  const removeFolder = async (root: string, rel: string) => {
    for (const f of await w3.workspace.listFolder(joinPath(root, rel)).catch(() => [] as string[])) {
      await w3.backend.invoke("fs_delete", { root, path: joinPath(root, rel, f) }).catch(() => {});
    }
  };
  /** The checkpoint's files, unpacked as a project would be (what Restore would write), into a folder of the project. */
  const unpackInto = async (root: string, name: string, rel: string) => {
    await removeFolder(root, rel);
    await w3.backend.invoke("project_unpack", { map: inFolder(root, name), dir: joinPath(root, rel), allowIncomplete: true, refuseDeletes: false, install: w3.settings.get<string>("game.installDir") });
  };
  type Stamp = { size: number; modified: number; hash?: string | null };
  const prints = async (files: string[], at: (file: string) => string): Promise<Manifest> => {
    const found: Manifest = {};
    let next = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (next < files.length) {
        const f = files[next++];
        const st = await w3.backend.invoke<Stamp | null>("fs_stat_hashed", { path: at(f) }).catch(() => null);
        if (st) found[f] = fingerprint(st);
      }
    }));
    return found;
  };
  const manifestOfFolder = async (root: string, rel: string) =>
    prints((await w3.workspace.listFolder(joinPath(root, rel))).filter(inCheckpoint), (f) => joinPath(root, rel, f));

  /** A checkpoint never changes, so what it holds is looked up once. */
  const manifests = new Map<string, Promise<Manifest>>();
  const manifestOf = (root: string, name: string): Promise<Manifest> => {
    const key = `${root}|${name}`;
    let m = manifests.get(key);
    if (!m) {
      m = exclusive(async () => {
        await unpackInto(root, name, SCRATCH);
        try { return await manifestOfFolder(root, SCRATCH); } finally { await removeFolder(root, SCRATCH); }
      });
      manifests.set(key, m);
      m.catch(() => manifests.delete(key));
    }
    return m;
  };

  let gen = 0;
  /** Starts the "what changed since the one before" lines of the list that is drawn (once per drawing). */
  let fillChanges: (() => void) | null = null;
  let started = false;
  let shownRoot: string | null = w3.workspace.project()?.root ?? null;
  /** The last Compare: the files that differ from the project, as of when it was made. */
  let compared: { root: string; name: string; label: string; changes: Changes } | null = null;

  const compare = async (project: ProjectInfo, r: Row) => {
    const root = project.root;
    // The project as the pack makes it, unpacked as the checkpoint is: the same layout on both sides, however the
    // project keeps its files (flat or split terrain, one file or many per object kind). What isn't saved isn't in it.
    const [before, now] = await w3.window.withProgress(`Comparing with ${labelOf(r)}`, () => exclusive(async () => {
      await removeFolder(root, COMPARE);
      const packed = `${COMPARE}/now.w3x`;
      await w3.backend.invoke("project_pack", { root, output: joinPath(root, packed) }).catch((e) => { throw new Error(`Not compared: the project doesn't pack: ${e instanceof Error ? e.message : String(e)}`); });
      try {
        await unpackInto(root, r.name, THEN);
        await w3.backend.invoke("project_unpack", { map: joinPath(root, packed), dir: joinPath(root, NOW), allowIncomplete: true, refuseDeletes: false, install: w3.settings.get<string>("game.installDir") });
      } finally {
        await w3.backend.invoke("fs_delete", { root, path: joinPath(root, packed) }).catch(() => {});
      }
      return [await manifestOfFolder(root, THEN), await manifestOfFolder(root, NOW)] as const;
    }));
    if (w3.workspace.project()?.root !== root) throw new Error("Not compared: another project was opened meanwhile.");
    compared = { root, name: r.name, label: labelOf(r), changes: changesBetween(before, now) };
    await w3.views.show("checkpoints");
    redraw();
  };

  const draw = async (el: HTMLElement, project: ProjectInfo, my: number) => {
    const all = await rows(project.root);
    const names = await list(project.root);
    const sizeOf = (path: string) => w3.backend.invoke<{ size: number } | null>("fs_stat", { path }).then((s) => s?.size ?? null, () => null);
    // The pack and what is kept beside it.
    const sizes = await Promise.all(all.map(async (r) => {
      const pack = await sizeOf(inFolder(project.root, r.name));
      if (pack === null) return null;
      const extra = await Promise.all(extrasOf(names, r.name).files.map((f) => sizeOf(joinPath(extraDir(project.root, r.name), f))));
      return extra.reduce<number>((n, s) => n + (s ?? 0), pack);
    }));
    if (my !== gen) return;
    const lines = new Map<string, HTMLElement>();
    const regular = all.filter((r) => !r.recovered);
    const tree = h("div.tree", {}, ...all.map((r, i) => {
      const changes = h("small.muted", {}, r.recovered ? "recovered" : "");
      lines.set(r.name, changes);
      return h("div.scm-log-row", { title: r.name },
        h("span.scm-log-subject", {}, labelOf(r)),
        sizes[i] === null ? null : h("small.muted", {}, formatBytes(sizes[i]!)),
        changes,
        h("button.icon-button", { title: "Compare with the project as saved now: the files that differ, each opening a diff", onclick: () => void compare(project, r).catch(failed) }, "⇄"),
        h("button.icon-button", { title: "Restore the project to this checkpoint (a checkpoint of what is there now is made first)", onclick: () => void restoreFlow(r.name).catch(failed) }, "↩"));
    }));
    const c = compared && compared.root === project.root ? compared : null;
    const changed = (c?.changes.changed.length ?? 0) + (c?.changes.added.length ?? 0) + (c?.changes.removed.length ?? 0);
    const panel = !c ? [] : [
      h("div.scm-branch", {}, h("span", {}, `${c.label} ↔ now: ${changeSummary(c.changes)}`),
        h("button.icon-button", { title: "Close the comparison", onclick: () => { compared = null; redraw(); } }, "✕")),
      h("div.tree.cp-compare", {}, ...([["M", c.changes.changed], ["A", c.changes.added], ["D", c.changes.removed]] as const).flatMap(([mark, paths]) => paths.map((path) =>
        h("div.scm-log-file", { title: mark === "A" ? "Not in the checkpoint: new since" : mark === "D" ? "In the checkpoint, gone now" : "Differs", onclick: () => void w3.editors.open(diffOf(path), "w3.diff").catch(failed) },
          h("span.scm-status", {}, mark), h("span.scm-log-name", {}, path))))),
      changed ? null : h("div.view-empty", {}, "The project's map files are as in this checkpoint."),
    ];
    el.replaceChildren(...panel.filter((x) => x !== null), tree, ...(all.length ? [] : [h("div.view-empty", {}, "No checkpoints yet. One is made every few minutes while there are saved changes.")]));
    fillChanges = () => {
      if (started || my !== gen) return;
      started = true;
      void (async () => {
        for (let i = 0; i < regular.length && my === gen; i++) {
          const line = lines.get(regular[i].name)!;
          const older = regular[i + 1];
          if (!older) { line.textContent = "first checkpoint"; continue; }
          try {
            const [a, b] = await Promise.all([manifestOf(project.root, older.name), manifestOf(project.root, regular[i].name)]);
            if (my === gen) line.textContent = changeSummary(changesBetween(a, b));
          } catch { if (my === gen) line.textContent = "changes unknown"; }
        }
      })();
    };
    if (el.offsetParent !== null) fillChanges();
  };

  /** Restore of the project to a checkpoint: asked about, editors closed (unsaved ones asked about), then replaced. */
  const restoreFlow = async (named?: string) => {
    const project = w3.workspace.project();
    if (!project) throw new Error("Open or import a project first.");
    const all = await rows(project.root);
    if (!all.length) { void w3.window.showInfo("This project has no checkpoints yet."); return; }
    const chosen = named === undefined
      ? await w3.window.quickPick(all.map((r) => r.recovered
        ? { label: `${r.known ? labelOf(r) : "unknown time"} (recovered)`, description: r.name, detail: "Moved here from a stray file; counts toward the checkpoints kept like the others.", value: r.name }
        : { label: labelOf(r), description: r.name, value: r.name }), { placeholder: "Restore the project to…" })
        .then((p) => (p?.value ? { name: p.value, label: p.label } : null))
      : (() => { const r = all.find((x) => x.name === named); return r ? { name: r.name, label: labelOf(r) } : null; })();
    if (named !== undefined && !chosen) throw new Error(`There's no checkpoint "${named}".`);
    if (!chosen) return;
    const c = await w3.window.showWarning(`Restore the project to ${chosen.label}? Its map files are replaced by that version; a checkpoint of what's there now is made first. Unsaved edits are asked about.`, "Restore", "Cancel");
    if (c !== "Restore") return;
    await settle();
    if (!(await w3.editors.closeAllAsking())) return;
    const note = await restore(project, chosen.name);
    compared = null;
    redraw();
    if (note) void w3.window.showInfo(note);
  };

  const timer = setInterval(() => void tick().catch(() => {}), POLL);
  ctx.subscriptions.push(
    w3.mcp.registerTool("list_checkpoints", async () => {
      const project = w3.workspace.project();
      if (!project) throw new Error("No project is open in W3Proj Studio.");
      const names = await list(project.root);
      return [
        ...newestFirst(names).map((c) => ({ name: c.name, at: new Date(c.time).toLocaleString() as string | null })),
        ...(await recoveredList(project.root, names)).map((c) => ({ name: c.name, at: c.known ? new Date(c.time).toLocaleString() : null, recovered: true })),
      ];
    }),
    w3.mcp.registerTool("create_checkpoint", async () => {
      const project = w3.workspace.project();
      if (!project) throw new Error("No project is open in W3Proj Studio.");
      return { name: await create(project) };
    }),
    w3.mcp.registerTool("restore_checkpoint", async ({ name }) => {
      const project = w3.workspace.project();
      if (!project) throw new Error("No project is open in W3Proj Studio.");
      const names = await list(project.root);
      const regular = newestFirst(names).find((c) => c.name === name);
      const stray = regular ? undefined : (await recoveredList(project.root, names)).find((c) => c.name === name);
      const found = regular ?? (stray && { name: stray.name, time: stray.time, known: stray.known });
      if (!found) throw new Error(`There's no checkpoint "${String(name)}". list_checkpoints gives them.`);
      const requireSaved = () => {
        const unsaved = w3.editors.unsavedPaths();
        if (unsaved.length) throw new Error(`Not restored: ${unsaved.join(", ")} ${unsaved.length === 1 ? "has" : "have"} unsaved changes. Ask the user to save or discard them first.`);
      };
      requireSaved();
      const when = "known" in found && !found.known ? `${found.name} (recovered, time unknown)` : new Date(found.time).toLocaleString();
      if (!(await w3.window.confirm(`AI request: restore the map to the checkpoint of ${when}? Its files are replaced; a checkpoint of what's there now is made first.`, "Restore", 90_000))) {
        throw new Error("The user didn't confirm it in Studio, so nothing changed. Ask them before trying again.");
      }
      await settle();
      // Again: the user can go on editing while the question waits and the rebuilds settle, and every tab closes now.
      requireSaved();
      await w3.editors.closeAll();
      const note = await restore(project, found.name);
      return `Restored the checkpoint of ${when}. undo_last_edit can't go back past this.${note ? ` Note: ${note}` : ""}`;
    }),
    { dispose: () => { clearInterval(timer); gen++; } },
    // `quiet` (other extensions, before something drastic): no message afterwards. Returns once a
    // checkpoint made for this call exists, also when an automatic one was running.
    w3.commands.register("w3.checkpoints.create", async (opts?: { quiet?: boolean }) => {
      const project = w3.workspace.project();
      if (!project) throw new Error("Open or import a project first.");
      if (!opts?.quiet) await w3.editors.saveAll();
      const name = await create(project);
      if (!opts?.quiet) void w3.window.showInfo(`Checkpoint saved: ${name}`);
    }),
    // For other extensions: the path of the newest checkpoint, null when there is none.
    w3.commands.register("w3.checkpoints.newest", async () => {
      const project = w3.workspace.project();
      const newest = project ? newestFirst(await list(project.root))[0] : undefined;
      return newest ? inFolder(project!.root, newest.name) : null;
    }),
    w3.commands.register("w3.checkpoints.restore", (name?: unknown) => restoreFlow(typeof name === "string" ? name : undefined)),
    w3.commands.register("w3.checkpoints.compare", async (name?: unknown) => {
      const project = w3.workspace.project();
      if (!project) throw new Error("Open or import a project first.");
      const all = await rows(project.root);
      let r = typeof name === "string" ? all.find((x) => x.name === name) : undefined;
      if (typeof name === "string" && !r) throw new Error(`There's no checkpoint "${name}".`);
      if (!r) {
        const pick = await w3.window.quickPick(all.map((x) => ({ label: labelOf(x), description: x.name, value: x.name })), { placeholder: "Compare the project now with…" });
        r = pick?.value ? all.find((x) => x.name === pick.value) : undefined;
      }
      if (r) await compare(project, r);
    }),
    w3.commands.register("w3.checkpoints.show", () => w3.views.show("checkpoints")),
    w3.views.register(VIEW, {
      actions: [{ icon: "+", title: "Create Checkpoint", command: "w3.checkpoints.create" }],
      render(el) {
        const my = ++gen;
        started = false;
        const project = w3.workspace.project();
        if (!project) { el.append(h("div.view-empty", {}, "Open a project to see its checkpoints.")); return; }
        el.append(h("div.view-empty", {}, "Reading checkpoints…"));
        void draw(el, project, my).catch((e) => {
          if (my === gen) el.replaceChildren(h("div.view-empty", {}, `Couldn't list the checkpoints: ${e instanceof Error ? e.message : String(e)}`));
        });
      },
      shown() { fillChanges?.(); },
    }),
    w3.workspace.onDidChange(() => {
      // Another project: its checkpoints, and a comparison of the old one means nothing.
      const root = w3.workspace.project()?.root ?? null;
      if (root === shownRoot) return;
      shownRoot = root;
      compared = null;
      redraw();
    }),
  );
}
