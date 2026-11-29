// `w3proj game object|objects|field|model`: the game's object data (what the Object Editor shows as defaults) read by
// the app's own code (lib/objects/metadata.ts loadKind) in Node, so an AI needs no knowledge of the SLK layouts. The CLI
// (crates/cli, gamedata.rs) starts this with the job as its argument and answers the game reads over the pipe; the
// report goes back as `{ data, lines }` (JSON for --json, lines otherwise). Nothing is written.

import { headless } from "./host";
import { loadKind, type FieldMeta, type KindData } from "../lib/objects/metadata";
import { mdxPathOf } from "../lib/model/mdxpath";
import { parseModel } from "../lib/model/mdl";
import { neverStoredLast, textureCandidates } from "../lib/model/texpath";

/** `--kind` words and the app's kind ids (the object file extensions). */
export const KIND_WORDS: Record<string, string> = {
  units: "w3u", items: "w3t", abilities: "w3a", buffs: "w3h", destructables: "w3b", doodads: "w3d", upgrades: "w3q",
};
const WORD_OF = Object.fromEntries(Object.entries(KIND_WORDS).map(([w, k]) => [k, w]));
const MODES = ["sd", "hd", "de"];
/** Replaceable texture ids the game fills in. */
const REPLACEABLE: Record<number, string> = { 1: "TeamColor", 2: "TeamGlow", 11: "Cliff", 21: "LordaeronTree", 31: "AshenvaleTree", 32: "BarrensTree", 33: "NorthrendTree", 34: "Mushroom", 35: "RuinsTree", 36: "OutlandMushroomTree" };

export interface GameDataJob {
  op: "object" | "objects" | "field" | "model";
  settings: Record<string, unknown>;
  kind?: string;
  /** object/model: the id or (model) a model path; field: the rawcode. */
  arg?: string;
  search?: string;
  /** The art set(s): one for object; for model, one, or none for all three. */
  mode?: string;
  /** object: also the fields with no value. */
  all?: boolean;
}

export interface GameDataReport { data: unknown; lines: string[] }

const kindOf = (word: string | undefined): string | undefined => {
  if (word === undefined) return undefined;
  const k = KIND_WORDS[word.toLowerCase()];
  if (!k) throw new Error(`no kind ${JSON.stringify(word)} (${Object.keys(KIND_WORDS).join(", ")})`);
  return k;
};

/** The kind an id is in; an id in several kinds needs --kind. */
async function findKind(w3: Parameters<typeof loadKind>[0], id: string, only: string | undefined): Promise<{ kind: string; data: KindData }> {
  const kinds = only ? [only] : Object.values(KIND_WORDS);
  const found: { kind: string; data: KindData }[] = [];
  for (const kind of kinds) {
    const data = await loadKind(w3, kind);
    if (data.baseIds.includes(id)) found.push({ kind, data });
  }
  if (!found.length) throw new Error(`no object ${JSON.stringify(id)}${only ? ` in ${WORD_OF[only]}` : " in any kind"} (ids are case-sensitive: \`w3proj game objects --search\` finds them)`);
  if (found.length > 1) throw new Error(`${id} is in several kinds (${found.map((f) => WORD_OF[f.kind]).join(", ")}): add --kind`);
  return found[0];
}

const isModelField = (f: FieldMeta) => f.slk === "Profile" && (f.type === "model" || f.type === "modelList");

/** A field's value(s): one per level for a leveled field. */
function valuesOf(data: KindData, id: string, f: FieldMeta, mode: string): (string | null)[] {
  const count = f.repeat > 0 ? data.levels(id) : 1;
  const out: (string | null)[] = [];
  for (let level = 1; level <= count; level++) {
    const v = data.defaultValue(id, f, f.repeat > 0 ? level : 0, mode);
    out.push(v === undefined ? null : f.valueType === "string" ? data.westring(v) : v);
  }
  return out;
}

async function object(w3: Parameters<typeof loadKind>[0], job: GameDataJob): Promise<GameDataReport> {
  const id = job.arg ?? "";
  const mode = job.mode ?? "sd";
  const { kind, data } = await findKind(w3, id, kindOf(job.kind));
  const fields = data.fieldsFor(id).map((f) => {
    const values = valuesOf(data, id, f, mode);
    return { id: f.id, name: f.label, type: f.type, category: f.category, leveled: f.repeat > 0, values };
  });
  const shown = job.all ? fields : fields.filter((f) => f.values.some((v) => v !== null && v !== ""));
  const name = data.names.get(id) ?? "";
  const lines = [`${id}  ${WORD_OF[kind]}  ${name}  (mode ${mode}, ${shown.length} of ${fields.length} fields have a value)`];
  for (const f of shown) {
    const v = f.leveled ? f.values.map((x, i) => `L${i + 1}=${x ?? "-"}`).join(" ") : (f.values[0] ?? "-");
    lines.push(`${f.id}  ${f.name}  ${f.type}  ${v}`);
  }
  return { data: { id, kind: WORD_OF[kind], name, mode, fields: shown }, lines };
}

async function objects(w3: Parameters<typeof loadKind>[0], job: GameDataJob): Promise<GameDataReport> {
  const only = kindOf(job.kind);
  const search = (job.search ?? "").trim().toLowerCase();
  const rows: { id: string; kind: string; name: string }[] = [];
  for (const kind of only ? [only] : Object.values(KIND_WORDS)) {
    const data = await loadKind(w3, kind);
    for (const id of data.baseIds) {
      const name = data.names.get(id) ?? "";
      if (search && !`${id} ${name} ${data.searchText(id)}`.toLowerCase().includes(search)) continue;
      rows.push({ id, kind: WORD_OF[kind], name });
    }
  }
  return { data: rows, lines: rows.map((r) => `${r.id}  ${r.kind}  ${r.name}`) };
}

async function field(w3: Parameters<typeof loadKind>[0], job: GameDataJob): Promise<GameDataReport> {
  const code = job.arg ?? "";
  const only = kindOf(job.kind);
  const rows: Record<string, unknown>[] = [];
  const lines: string[] = [];
  for (const kind of only ? [only] : Object.values(KIND_WORDS)) {
    const f = (await loadKind(w3, kind)).fieldById.get(code);
    if (!f) continue;
    const use = kind === "w3u" ? ["useUnit", "useHero", "useBuilding"].filter((k) => f.use[k] === "1").map((k) => k.slice(3).toLowerCase()) : [];
    const row = {
      id: f.id, kind: WORD_OF[kind], name: f.label, category: f.category, type: f.type, valueType: f.valueType,
      table: f.slk, column: f.field, levels: f.repeat > 0, range: f.range ?? null,
      ...(use.length ? { usedBy: use } : {}), ...(f.useSpecific ? { onlyFor: f.useSpecific } : {}), ...(f.notSpecific ? { notFor: f.notSpecific } : {}),
    };
    rows.push(row);
    const range = f.range ? `  range ${JSON.stringify(f.range)}` : "";
    const extra = [use.length ? `used by ${use.join("/")}` : "", f.useSpecific ? `only for ${f.useSpecific.join(",")}` : "", f.notSpecific ? `not for ${f.notSpecific.join(",")}` : ""].filter(Boolean).join("; ");
    lines.push(`${f.id}  ${WORD_OF[kind]}  ${f.label}  ${f.type}${f.repeat > 0 ? " (per level)" : ""}  ${f.slk}.${f.field}${range}${extra ? `  ${extra}` : ""}`);
  }
  if (!rows.length) throw new Error(`no field ${JSON.stringify(code)}${only ? ` in ${WORD_OF[only]}` : ""} (rawcodes are case-sensitive, e.g. uhpm)`);
  return { data: rows, lines };
}

/** What a model needs: its texture list, each looked up in the game's storage as the viewer does. */
async function texturesOf(game: ReturnType<typeof headless>["w3"]["game"], path: string): Promise<{ file: string; textures: Record<string, unknown>[] } | { file: string; error: string }> {
  const file = mdxPathOf(path);
  let bytes: Uint8Array;
  try { bytes = await game.read(file); } catch (e) { return { file, error: `not found in the game (${e instanceof Error ? e.message : String(e)})` }; }
  let model;
  try { model = parseModel(bytes); } catch (e) { return { file, error: `can't be read as a model (${e instanceof Error ? e.message : String(e)})` }; }
  const textures: Record<string, unknown>[] = [];
  for (const t of model.textures) {
    if (t.replaceableId || !t.path) {
      textures.push({ path: t.path, replaceable: REPLACEABLE[t.replaceableId] ?? `id ${t.replaceableId}` });
      continue;
    }
    const names = neverStoredLast(textureCandidates(t.path, file));
    const hits = await game.resolveMany(names);
    textures.push({ path: t.path, storedAs: hits.find((h) => h) ?? null });
  }
  return { file, textures };
}

async function model(job: GameDataJob, manifests: Record<string, unknown>[]): Promise<GameDataReport> {
  const arg = job.arg ?? "";
  const modes = job.mode ? [job.mode] : MODES;
  const isPath = /[\\/.]/.test(arg);
  const data: { source: string; modes: Record<string, unknown>[] } = { source: arg, modes: [] };
  const lines: string[] = [];
  for (const mode of modes) {
    // One host per mode: the game's files are read through the mode's layers.
    const h = headless(manifests as never, { ...job.settings, "game.graphicsMode": mode });
    const paths: { field?: string; path: string }[] = [];
    if (isPath) paths.push({ path: arg });
    else {
      const { kind, data: kd } = await findKind(h.w3, arg, kindOf(job.kind));
      for (const f of kd.fieldsFor(arg).filter(isModelField)) {
        for (const v of valuesOf(kd, arg, f, mode)) {
          for (const p of (v ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
            if (!paths.some((x) => x.path === p && x.field === f.id)) paths.push({ field: f.id, path: p });
          }
        }
      }
      lines.push(`# ${arg} (${WORD_OF[kind]}, ${kd.names.get(arg) ?? ""})`);
    }
    const found: Record<string, unknown>[] = [];
    /** A texture several of the mode's models share is listed once. */
    const listed = new Set<string>();
    for (const p of paths) {
      const r = await texturesOf(h.w3.game, p.path);
      found.push({ ...(p.field ? { field: p.field } : {}), path: p.path, ...r });
      lines.push(`${mode}  ${p.field ? `${p.field}  ` : ""}${p.path}  -> ${r.file}${"error" in r ? `  ERROR ${r.error}` : ""}`);
      if ("textures" in r) {
        for (const t of r.textures) {
          const key = String(t.path || t.replaceable);
          if (listed.has(key)) continue;
          listed.add(key);
          lines.push(`${mode}    texture  ${t.path || "(none)"}${t.replaceable ? `  [replaceable ${t.replaceable}]` : t.storedAs ? `  -> ${t.storedAs}` : "  NOT FOUND in the game"}`);
        }
      }
    }
    if (!paths.length) lines.push(`${mode}  (no model)`);
    data.modes.push({ mode, models: found });
  }
  return { data, lines };
}

export async function gamedata(job: GameDataJob): Promise<GameDataReport> {
  if (!["object", "objects", "field", "model"].includes(job.op)) throw new Error(`no game data operation ${JSON.stringify(job.op)}`);
  if (job.mode !== undefined && !MODES.includes(job.mode)) throw new Error(`--mode must be sd, hd or de`);
  if (job.op !== "objects" && !job.arg) throw new Error(`game ${job.op} needs an argument`);
  const settings = { ...job.settings, ...(job.mode ? { "game.graphicsMode": job.mode } : {}) };
  if (job.op === "model") return model({ ...job, settings }, []);
  const { w3 } = headless([], settings);
  return job.op === "object" ? object(w3, job) : job.op === "objects" ? objects(w3, job) : field(w3, job);
}
