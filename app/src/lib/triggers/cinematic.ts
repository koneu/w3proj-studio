// A GUI trigger's actions on a time line, and the camera and overlay state at a time on it (the terrain view's
// Cinematic timeline plays this). Pure: actions and camera objects in, timed entries and camera fields out.
//
// TIMING RULE per action kind. Game time in seconds. Only the actions that wait advance the time the next action
// starts at; everything else returns at once and its effect runs on beside the following actions:
//   blocks: Wait (TriggerSleepAction), Wait (polled) (PolledWait), Wait for sound (WaitForSoundBJ), a transmission
//           with its "wait" box on (for the transmission's duration).
//   return at once, effect runs for a duration: camera apply (CameraSetupApplyForPlayer, ...Smooth), pans, camera
//           field changes, Reset camera, fades and filters, a transmission with "wait" off.
//   return at once, no duration: cinematic mode on/off, every other action (a zero-length tick with its name).
//   ends the timed part (a marker says why): a wait for a condition, a wait or a duration that isn't a constant
//           (variable, function call), a wait for a sound whose length is unknown, a transmission that waits with an
//           unknown length, Skip Remaining Actions, a block whose repeat count isn't constant and that takes time,
//           and an end after MAX_ENTRIES entries.
//   If/Then/Else: the actions of one branch, as the caller picks (`ctx.ifChoice`, default Then): the conditions
//           can't be evaluated. Loops with a constant count (For Loop A / B / Variable with constant bounds) repeat
//           their body that many times.
//
// ASSUMPTIONS (the game's own rules weren't measured; app-smoke can't tell; "[game]" in open points):
//   - Timed camera moves interpolate every field linearly from the field's value when the move starts to the target;
//     rotation takes the shorter way round. The game may ease them.
//   - A newer move of a field replaces the older one from where that has got to; other fields go on.
//   - A transmission's duration follows Blizzard.j's GetTransmissionDuration: add = sound length + time, set = time,
//     subtract = sound length - time (never below 0); its wait is that duration.
//   - Wait for sound waits the sound's length plus its offset (the sound taken as just started).
//   - Fade out / in run the given duration; "fade out then in" runs out and in at half the duration each.
//   - The letterbox bars show while cinematic mode is on.

import { ident } from "../script/names";
import type { Eca, Param } from "./wtg";

/** What a camera object (war3map.w3c) holds, as far as the timeline moves. Angles in degrees. */
export interface CinCamera {
  name: string;
  targetX: number;
  targetY: number;
  zOffset?: number;
  rotation: number;
  angleOfAttack: number;
  distance: number;
  roll?: number;
  fieldOfView: number;
  farZ?: number;
}

/** The camera as fields a move changes. Angles in degrees. */
export interface CamState {
  x: number; y: number; z: number; distance: number; angleOfAttack: number; rotation: number; fieldOfView: number; roll: number; farZ: number;
}
export type CamField = keyof CamState;
export const CAM_FIELDS: readonly CamField[] = ["x", "y", "z", "distance", "angleOfAttack", "rotation", "fieldOfView", "roll", "farZ"];

export interface CinematicContext {
  cameras: readonly CinCamera[];
  /** A sound's length in seconds by its trigger variable (gg_snd_<name>); undefined when unknown. */
  soundSeconds?(variable: string): number | undefined;
  /** A preset parameter's script text (TriggerData's [TriggerParams]); the value itself without it. */
  preset?(value: string): string;
  /** A text parameter's text (a TRIGSTR_ number resolved through the map's strings); the value itself without it. */
  text?(value: string): string;
  /** A point parameter (a Location call, a region's centre) as x and y, when the caller can work it out. Literal
   *  Location(x, y) calls are read here. */
  point?(p: Param): [number, number] | undefined;
  /** Which branch of the If/Then/Else block at `path` is laid out. Default "then". */
  ifChoice?(path: number[]): "then" | "else";
}

export type EntryKind = "camera" | "pan" | "field" | "wait" | "transmission" | "fade" | "filter" | "mode" | "branch" | "tick";

/** Where a move takes fields: absolute values, or `reset` for the camera the view had before. */
export interface Move { targets: Partial<CamState>; reset?: boolean }
export interface OverlayPhase { duration: number; from: [number, number, number, number]; to: [number, number, number, number] }

export interface Entry {
  kind: EntryKind;
  /** The GUI function. */
  action: string;
  label: string;
  /** Seconds since the trigger started. */
  start: number;
  /** How long the effect runs (a wait's length, a move's, a transmission's); 0 for a tick. */
  duration: number;
  /** The duration is known (a transmission with an unknown sound length isn't). */
  known: boolean;
  /** The action delays the ones after it by `duration`. */
  blocks: boolean;
  /** The action's place in the trigger: indices through ecas and children. */
  path: number[];
  /** Which pass of a loop (1-based), when inside one. */
  loop?: number;
  /** Camera move (apply, pan, field) as the camera objects tell it. */
  move?: Move;
  /** Why a camera move doesn't move (unknown camera, a point that can't be worked out). */
  note?: string;
  subtitle?: { speaker: string; text: string };
  overlay?: OverlayPhase[];
  /** Cinematic mode on or off (kind "mode"). */
  mode?: boolean;
}

export interface Choice { path: number[]; label: string; hasElse: boolean; taken: "then" | "else" }
export interface EndMarker { path: number[]; at: number; reason: string }
export interface Timeline {
  entries: Entry[];
  /** Seconds: the end of the last effect or wait. */
  total: number;
  /** Where the timed part stopped, if it did. */
  end: EndMarker | null;
  /** The If/Then/Else blocks met, for the view to pick branches. */
  choices: Choice[];
}

export interface CinematicAnswer { ok: true; timeline: Timeline }
export interface CinematicRefusal { ok: false; reason: string }

/** The most entries one timeline holds (loops can make many). */
export const MAX_ENTRIES = 2000;

const CAMERA_KINDS: ReadonlySet<EntryKind> = new Set(["camera", "pan", "field", "transmission", "fade", "filter", "mode"]);

type Num = { v: number } | { why: string };
const isNum = (n: Num): n is { v: number } => "v" in n;

/** What the parameter is, as text for a reason. */
function describe(p: Param | undefined): string {
  if (!p) return "missing";
  if (p.call) return `${p.call.name}(…)`;
  if (p.type === 1) return `variable ${p.value}`;
  return `"${p.value}"`;
}

function num(p: Param | undefined): Num {
  if (!p) return { why: "missing" };
  if (p.call || p.index || p.type === 1 || p.type === 2) return { why: describe(p) };
  const v = Number(p.value.trim());
  return p.value.trim() !== "" && Number.isFinite(v) ? { v } : { why: describe(p) };
}

/** A yes/no preset: its script text "true", or (no script text given) the names of TriggerData's presets for yes. */
const truthy = (p: Param | undefined, preset: (v: string) => string) => /^(true|CameraApply|OnOffOn|WaitDontWait)$/i.test(p ? preset(p.value).trim() : "");
/** A text parameter as shown (a TRIGSTR_ reference resolved by `ctx.text`); a call as its name. */
const textOf = (p: Param | undefined, ctx: CinematicContext) => (p && !p.call ? (ctx.text?.(p.value) ?? p.value) : p?.call ? `${p.call.name}(…)` : "");

const cameraName = (p: Param | undefined) => (p && p.type === 1 && p.value.startsWith("gg_cam_") ? p.value : undefined);

/** Where a point parameter is: Location(x, y) with constant numbers, else what `ctx.point` says. */
function pointOf(p: Param | undefined, ctx: CinematicContext): [number, number] | undefined {
  if (!p) return undefined;
  if (p.call && /^Location$/i.test(p.call.name)) {
    const x = num(p.call.params[0]), y = num(p.call.params[1]);
    if (isNum(x) && isNum(y)) return [x.v, y.v];
  }
  return ctx.point?.(p);
}

const camState = (c: CinCamera): Partial<CamState> => ({
  x: c.targetX, y: c.targetY, z: c.zOffset ?? 0, distance: c.distance, angleOfAttack: c.angleOfAttack, rotation: c.rotation,
  fieldOfView: c.fieldOfView, roll: c.roll ?? 0, ...(c.farZ !== undefined && Number.isFinite(c.farZ) ? { farZ: c.farZ } : {}),
});

/** The camera fields by their script text (CAMERA_FIELD_…) or TriggerData's preset name (CameraField…), letters only. */
const FIELD_OF: Record<string, CamField> = {
  targetdistance: "distance", angleofattack: "angleOfAttack", aoa: "angleOfAttack", fieldofview: "fieldOfView", fov: "fieldOfView",
  roll: "roll", rotation: "rotation", zoffset: "z", farz: "farZ",
};
const fieldOf = (value: string) => FIELD_OF[value.replace(/^CAMERA_FIELD_/i, "").replace(/^CameraField/i, "").replace(/[^a-z]/gi, "").toLowerCase()];

const pct = (v: number) => Math.min(1, Math.max(0, v / 100));

interface Walker {
  ctx: CinematicContext;
  preset: (v: string) => string;
  entries: Entry[];
  choices: Choice[];
  t: number;
  end: EndMarker | null;
}

/**
 * The actions of a GUI trigger on a time line, in the order they run. `ecas` is the trigger's list (events and
 * conditions are skipped). A trigger in custom script, or without any cinematic action, is refused with a plain
 * reason.
 */
export function layoutCinematic(trigger: { isCustom: boolean; ecas: readonly Eca[] }, ctx: CinematicContext): CinematicAnswer | CinematicRefusal {
  if (trigger.isCustom) return { ok: false, reason: "This trigger is custom script: the timeline reads GUI actions only." };
  const w: Walker = { ctx, preset: ctx.preset ?? ((v) => v), entries: [], choices: [], t: 0, end: null };
  const top = trigger.ecas.map((e, i) => ({ e, i })).filter(({ e }) => e.kind === 2);
  walk(w, top.map(({ e }) => e), top.map(({ i }) => [i]), undefined);
  const total = w.entries.reduce((m, e) => Math.max(m, e.start + e.duration), w.t);
  if (!w.entries.some((e) => CAMERA_KINDS.has(e.kind))) return { ok: false, reason: "This trigger has no cinematic action (camera, transmission, fade or cinematic mode)." };
  return { ok: true, timeline: { entries: w.entries, total, end: w.end, choices: w.choices } };
}

function push(w: Walker, e: Omit<Entry, "start" | "known" | "blocks"> & { known?: boolean; blocks?: boolean }, loop: number | undefined) {
  if (w.end) return;
  if (w.entries.length >= MAX_ENTRIES) { w.end = { path: e.path, at: w.t, reason: `more than ${MAX_ENTRIES} entries: the timeline stops here` }; return; }
  w.entries.push({ ...e, start: w.t, known: e.known ?? true, blocks: e.blocks ?? false, ...(loop !== undefined ? { loop } : {}) });
  if (e.blocks && e.known !== false) w.t += e.duration;
}

const stop = (w: Walker, path: number[], reason: string) => { if (!w.end) w.end = { path, at: w.t, reason }; };

function walk(w: Walker, list: readonly Eca[], paths: number[][], loop: number | undefined) {
  for (let n = 0; n < list.length && !w.end; n++) {
    const e = list[n], path = paths[n];
    if (!e.enabled || e.kind !== 2) continue;
    one(w, e, path, loop);
  }
}

/** The children of `e` with their paths. */
const kids = (e: Eca, path: number[], group?: number) => {
  const all = e.children.map((c, i) => ({ c, p: [...path, i] }));
  const own = group === undefined ? all : all.filter(({ c }) => (c.group ?? 0) === group);
  return { list: own.map(({ c }) => c), paths: own.map(({ p }) => p) };
};

function one(w: Walker, e: Eca, path: number[], loop: number | undefined) {
  const { ctx, preset } = w;
  const P = e.params;
  const base = { action: e.name, path };
  const tick = (label = e.name) => push(w, { ...base, kind: "tick", label, duration: 0 }, loop);
  switch (e.name) {
    case "CommentString": return;
    case "TriggerSleepAction": case "PolledWait": {
      const d = num(P[0]);
      if (!isNum(d)) return stop(w, path, `${e.name === "PolledWait" ? "Wait (polled)" : "Wait"} for ${d.why}: the duration isn't a constant`);
      const secs = Math.max(0, d.v);
      return push(w, { ...base, kind: "wait", label: `${e.name === "PolledWait" ? "Wait (polled)" : "Wait"} ${secs} s`, duration: secs, blocks: true }, loop);
    }
    case "WaitForSoundBJ": case "TriggerWaitForSound": {
      const off = num(P[1]);
      const len = P[0] && P[0].type === 1 ? ctx.soundSeconds?.(P[0].value) : undefined;
      if (len === undefined || !isNum(off)) return stop(w, path, `Wait for sound ${describe(P[0])}: ${len === undefined ? "the sound's length is unknown" : "the offset isn't a constant"}`);
      const secs = Math.max(0, len + off.v);
      return push(w, { ...base, kind: "wait", label: `Wait for sound ${P[0].value} (${secs.toFixed(2)} s)`, duration: secs, blocks: true }, loop);
    }
    case "WaitForCondition": case "TriggerWaitForCondition":
      return stop(w, path, "Wait for a condition: how long it takes can't be told");
    case "ReturnAction": return stop(w, path, "Skip Remaining Actions: the trigger stops here");
    case "CameraSetupApplyForPlayer": case "CameraSetupApplyForPlayerSmooth": {
      const cam = cameraName(P[1]);
      // Both forms take the duration fourth (the smooth one adds ease in, ease out and a factor after it).
      const d = num(P[3]);
      if (!isNum(d)) return stop(w, path, `Apply camera over ${d.why}: the duration isn't a constant`);
      const pan = truthy(P[0], preset);
      const found = cam ? ctx.cameras.find((c) => `gg_cam_${ident(c.name)}` === cam) : undefined;
      const label = `Apply ${cam ? cam.slice(7) : describe(P[1])} over ${Math.max(0, d.v)} s${pan ? "" : " (target kept)"}`;
      if (!found) return push(w, { ...base, kind: "camera", label, duration: Math.max(0, d.v), note: cam ? `The map has no camera ${cam.slice(7)}.` : `The camera is ${describe(P[1])}: not known here.` }, loop);
      const targets = camState(found);
      if (!pan) { delete targets.x; delete targets.y; }
      return push(w, { ...base, kind: "camera", label, duration: Math.max(0, d.v), move: { targets } }, loop);
    }
    case "ResetToGameCameraForPlayer": {
      const d = num(P[1]);
      if (!isNum(d)) return stop(w, path, `Reset camera over ${d.why}: the duration isn't a constant`);
      return push(w, { ...base, kind: "camera", label: `Reset to the game camera over ${Math.max(0, d.v)} s`, duration: Math.max(0, d.v), move: { targets: {}, reset: true } }, loop);
    }
    case "PanCameraToTimedForPlayer": case "PanCameraToTimedLocForPlayer": case "SmartCameraPanBJ":
    case "PanCameraToTimedWithZForPlayer": case "PanCameraToTimedLocWithZForPlayer":
    case "PanCameraToForPlayer": case "PanCameraToLocForPlayer": {
      const byLoc = /Loc|Smart/.test(e.name), withZ = /WithZ/.test(e.name), timed = /Timed|Smart/.test(e.name);
      // Arguments: player, then (x, y) or a location, then z when "WithZ", then the duration when timed.
      const z = withZ ? num(P[byLoc ? 2 : 3]) : undefined;
      const point = byLoc ? pointOf(P[1], ctx) : (() => { const x = num(P[1]), y = num(P[2]); return isNum(x) && isNum(y) ? [x.v, y.v] as [number, number] : undefined; })();
      const dIndex = (byLoc ? 2 : 3) + (withZ ? 1 : 0);
      const d = timed ? num(P[dIndex]) : { v: 0 };
      if (!isNum(d)) return stop(w, path, `Pan camera over ${d.why}: the duration isn't a constant`);
      const secs = Math.max(0, d.v);
      const label = `Pan camera over ${secs} s`;
      if (!point) return push(w, { ...base, kind: "pan", label, duration: secs, note: `The point (${describe(byLoc ? P[1] : P[2])}) can't be worked out here: the camera doesn't move.` }, loop);
      const targets: Partial<CamState> = { x: point[0], y: point[1] };
      if (z && isNum(z)) targets.z = z.v;
      return push(w, { ...base, kind: "pan", label, duration: secs, move: { targets } }, loop);
    }
    case "SetCameraFieldForPlayer": {
      const field = fieldOf(P[1] ? preset(P[1].value) : "");
      const v = num(P[2]), d = num(P[3]);
      if (!isNum(d)) return stop(w, path, `Camera field over ${d.why}: the duration isn't a constant`);
      const secs = Math.max(0, d.v);
      if (!field || !isNum(v)) return push(w, { ...base, kind: "field", label: `Set camera field over ${secs} s`, duration: secs, note: !field ? `The camera field (${describe(P[1])}) isn't one the view shows.` : `The value (${isNum(v) ? v.v : v.why}) isn't a constant.` }, loop);
      return push(w, { ...base, kind: "field", label: `Set camera ${field} to ${v.v} over ${secs} s`, duration: secs, move: { targets: { [field]: v.v } } }, loop);
    }
    case "TransmissionFromUnitWithNameBJ": case "TransmissionFromUnitTypeWithNameBJ": {
      // (force, unit, name, sound, message, method, time, wait) or (force, player, unit type, name, point, sound, message, method, time, wait).
      const o = e.name === "TransmissionFromUnitWithNameBJ" ? 0 : 2;
      const speaker = textOf(P[2 + (o ? 1 : 0)], ctx);
      const sound = P[3 + o], message = textOf(P[4 + o], ctx);
      const type = preset(P[5 + o]?.value ?? ""), tv = num(P[6 + o]);
      const wait = truthy(P[7 + o], preset);
      if (!isNum(tv)) return stop(w, path, `Transmission with time ${tv.why}: not a constant`);
      const len = sound && sound.type === 1 ? ctx.soundSeconds?.(sound.value) : undefined;
      const given = Math.max(0, tv.v);
      let dur: number | undefined;
      if (/TIMETYPE_SET|AddSetToSet/i.test(type)) dur = given;
      else if (/TIMETYPE_ADD|AddSetToAdd/i.test(type)) dur = len === undefined ? undefined : len + given;
      else if (/TIMETYPE_SUB|AddSetToSub/i.test(type)) dur = len === undefined ? undefined : len - given;
      else dur = len;
      const subtitle = { speaker, text: message };
      if (dur === undefined) {
        const why = `the sound's length is unknown (${describe(sound)})`;
        if (wait) return stop(w, path, `Transmission waits, but ${why}`);
        return push(w, { ...base, kind: "transmission", label: `${speaker}: ${message}`, duration: 0, known: false, subtitle, note: `Duration unknown: ${why}.` }, loop);
      }
      dur = Math.max(0, dur);
      return push(w, { ...base, kind: "transmission", label: `${speaker}: ${message}`, duration: dur, blocks: wait && dur > 0, subtitle }, loop);
    }
    case "CinematicFadeBJ": {
      const kind = preset(P[0]?.value ?? ""), d = num(P[1]), r = num(P[3]), g = num(P[4]), b = num(P[5]), tr = num(P[6]);
      if (!isNum(d)) return stop(w, path, `Fade over ${d.why}: the duration isn't a constant`);
      const rgb: [number, number, number] = [isNum(r) ? pct(r.v) : 0, isNum(g) ? pct(g.v) : 0, isNum(b) ? pct(b.v) : 0];
      const a = 1 - pct(isNum(tr) ? tr.v : 0), secs = Math.max(0, d.v);
      const out = (dur: number): OverlayPhase => ({ duration: dur, from: [...rgb, 0], to: [...rgb, a] });
      const into = (dur: number): OverlayPhase => ({ duration: dur, from: [...rgb, a], to: [...rgb, 0] });
      const outIn = /FADEOUTIN|OUTIN|OutIn/i.test(kind), fadeIn = !outIn && /FADEIN|FadeIn/i.test(kind);
      const overlay = outIn ? [out(secs / 2), into(secs / 2)] : fadeIn ? [into(secs)] : [out(secs)];
      return push(w, { ...base, kind: "fade", label: `Fade ${outIn ? "out and in" : fadeIn ? "in" : "out"} over ${secs} s`, duration: secs, overlay }, loop);
    }
    case "CinematicFadeCommonBJ": {
      // (red, green, blue, duration, texture, start transparency, end transparency): percentages.
      const r = num(P[0]), g = num(P[1]), b = num(P[2]), d = num(P[3]), t0 = num(P[5]), t1 = num(P[6]);
      if (!isNum(d)) return stop(w, path, `Fade over ${d.why}: the duration isn't a constant`);
      const rgb: [number, number, number] = [isNum(r) ? pct(r.v) : 0, isNum(g) ? pct(g.v) : 0, isNum(b) ? pct(b.v) : 0];
      const secs = Math.max(0, d.v);
      const overlay: OverlayPhase[] = [{ duration: secs, from: [...rgb, 1 - pct(isNum(t0) ? t0.v : 100)], to: [...rgb, 1 - pct(isNum(t1) ? t1.v : 100)] }];
      return push(w, { ...base, kind: "fade", label: `Fade over ${secs} s`, duration: secs, overlay }, loop);
    }
    case "CinematicFilterGenericBJ": {
      // (duration, blend mode, texture, red, green, blue, transparency; then the same for the end).
      const d = num(P[0]);
      if (!isNum(d)) return stop(w, path, `Filter over ${d.why}: the duration isn't a constant`);
      const col = (o: number): [number, number, number, number] => {
        const v = [0, 1, 2, 3].map((i) => num(P[o + i]));
        return [isNum(v[0]) ? pct(v[0].v) : 0, isNum(v[1]) ? pct(v[1].v) : 0, isNum(v[2]) ? pct(v[2].v) : 0, 1 - pct(isNum(v[3]) ? v[3].v : 100)];
      };
      const secs = Math.max(0, d.v);
      return push(w, { ...base, kind: "filter", label: `Filter over ${secs} s`, duration: secs, overlay: [{ duration: secs, from: col(3), to: col(7) }] }, loop);
    }
    case "CinematicModeBJ": case "CinematicModeExBJ": {
      const on = truthy(P[0], preset);
      return push(w, { ...base, kind: "mode", label: `Cinematic mode ${on ? "on" : "off"}`, duration: 0, mode: on }, loop);
    }
    case "IfThenElseMultiple": {
      const taken = ctx.ifChoice?.(path) ?? "then";
      const hasElse = e.children.some((c) => c.group === 2);
      w.choices.push({ path, label: `If/Then/Else at ${path.map((i) => i + 1).join(".")}`, hasElse, taken });
      push(w, { ...base, kind: "branch", label: `If/Then/Else: ${taken === "then" ? "Then" : "Else"} laid out`, duration: 0 }, loop);
      const k = kids(e, path, taken === "then" ? 1 : 2);
      return walk(w, k.list, k.paths, loop);
    }
    case "ForLoopAMultiple": case "ForLoopBMultiple": case "ForLoopVarMultiple": {
      const lo = num(P[P.length - 2]), hi = num(P[P.length - 1]);
      const k = kids(e, path);
      if (!isNum(lo) || !isNum(hi)) return unknownRepeat(w, e, path, k, loop, `a loop whose bounds (${describe(P[P.length - 2])}, ${describe(P[P.length - 1])}) aren't constants`);
      const count = Math.max(0, Math.floor(hi.v) - Math.floor(lo.v) + 1);
      push(w, { ...base, kind: "branch", label: `Loop ${Math.floor(lo.v)} to ${Math.floor(hi.v)}: ${count} time${count === 1 ? "" : "s"}`, duration: 0 }, loop);
      for (let i = 1; i <= count && !w.end; i++) walk(w, k.list, k.paths, i);
      return;
    }
    default:
      if (e.children.length) return unknownRepeat(w, e, path, kids(e, path), loop, `${e.name} repeats its actions for as many as there are`);
      return tick();
  }
}

/** A block that repeats for a count that isn't a constant: its actions once; if they take time, the timed part ends. */
function unknownRepeat(w: Walker, e: Eca, path: number[], k: { list: Eca[]; paths: number[][] }, loop: number | undefined, why: string) {
  const before = w.entries.length, t0 = w.t;
  push(w, { action: e.name, path, kind: "branch", label: `${e.name}: repeat count unknown`, duration: 0 }, loop);
  walk(w, k.list, k.paths, loop);
  if (!w.end && (w.t > t0 || w.entries.slice(before).some((x) => x.duration > 0))) stop(w, path, `${why}: the time it takes can't be told`);
}

// ---- state at a time ---------------------------------------------------------------------------------------------

interface Seg { t0: number; t1: number; from: number; to: number }
const shortest = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

/**
 * The camera `t` seconds into the timeline, from `base` (the camera when it started). Moves are applied in order: a move
 * of a field starts from where that field is at its start and replaces the older move of it.
 */
export function cameraAt(tl: Timeline, t: number, base: CamState): CamState {
  const segs: Partial<Record<CamField, Seg>> = {};
  const value = (f: CamField, at: number): number => {
    const s = segs[f];
    if (!s) return base[f];
    if (at >= s.t1) return s.to;
    if (at <= s.t0) return s.from;
    return s.from + (s.to - s.from) * ((at - s.t0) / (s.t1 - s.t0));
  };
  for (const e of tl.entries) {
    if (!e.move || e.start > t) continue;
    const targets: Partial<CamState> = e.move.reset ? { ...base } : e.move.targets;
    for (const f of CAM_FIELDS) {
      const to = targets[f];
      if (to === undefined || !Number.isFinite(to)) continue;
      const from = value(f, e.start);
      segs[f] = { t0: e.start, t1: e.start + e.duration, from, to: f === "rotation" ? from + shortest(to - from) : to };
    }
  }
  const out = { ...base };
  for (const f of CAM_FIELDS) out[f] = value(f, t);
  return out;
}

export interface OverlayState {
  /** The fade or filter colour (0 to 1 each) and how much of it covers the view; null when none does. */
  fade: { rgb: [number, number, number]; alpha: number } | null;
  letterbox: boolean;
  subtitle: { speaker: string; text: string } | null;
}

/** What covers the view `t` seconds in: the fade (the latest fade or filter started), the letterbox, the subtitle. */
export function overlayAt(tl: Timeline, t: number): OverlayState {
  let fade: OverlayState["fade"] = null, letterbox = false, subtitle: OverlayState["subtitle"] = null;
  for (const e of tl.entries) {
    if (e.start > t) break;
    if (e.overlay) {
      let at = t - e.start, state: [number, number, number, number] | null = null;
      for (const ph of e.overlay) {
        if (at >= ph.duration) { state = ph.to; at -= ph.duration; continue; }
        const k = ph.duration > 0 ? at / ph.duration : 1;
        state = ph.from.map((v, i) => v + (ph.to[i] - v) * k) as [number, number, number, number];
        break;
      }
      fade = state && state[3] > 0 ? { rgb: [state[0], state[1], state[2]], alpha: state[3] } : null;
    }
    if (e.mode !== undefined) letterbox = e.mode;
    if (e.subtitle && e.known && t < e.start + e.duration) subtitle = e.subtitle;
  }
  return { fade, letterbox, subtitle };
}

/** The presets of the game's TriggerData.txt ([TriggerParams]: `Name=version,type,script text,display`) as name → script text. */
export function presetScripts(triggerData: string): Map<string, string> {
  const out = new Map<string, string>();
  let inside = false;
  for (const raw of triggerData.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) { inside = line === "[TriggerParams]"; continue; }
    if (!inside || line.startsWith("//")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const fields = line.slice(eq + 1).split(",");
    if (fields.length >= 3) out.set(line.slice(0, eq), fields[2].trim());
  }
  return out;
}
