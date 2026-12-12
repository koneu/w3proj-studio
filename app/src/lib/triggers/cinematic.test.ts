// The cinematic timeline's layout of a GUI trigger and the camera and overlay at a time (cinematic.ts), on made-up triggers.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cameraAt, layoutCinematic, overlayAt, presetScripts, type CamState, type CinCamera, type CinematicContext, type Timeline } from "./cinematic";
import type { Eca, Param } from "./wtg";

const lit = (value: string): Param => ({ type: 3, value });
const variable = (value: string): Param => ({ type: 1, value });
const preset = (value: string): Param => ({ type: 0, value });
const eca = (name: string, params: Param[] = [], children: Eca[] = [], group?: number): Eca =>
  ({ kind: 2, name, enabled: true, params, children, ...(group === undefined ? {} : { group }) });
const trig = (ecas: Eca[]) => ({ isCustom: false, ecas });
const close = (a: number, b: number, what = "") => assert.ok(Math.abs(a - b) < 1e-6, `${what} ${a} is not ${b}`);
const has = (actual: unknown, expected: unknown) => assert.partialDeepStrictEqual(actual, expected);

const cam = (name: string, o: Partial<CinCamera> = {}): CinCamera =>
  ({ name, targetX: 0, targetY: 0, zOffset: 0, rotation: 90, angleOfAttack: 304, distance: 1500, roll: 0, fieldOfView: 70, farZ: 5000, ...o });
const cameras = [cam("Cam A", { targetX: 100, targetY: 200 }), cam("Cam B", { targetX: 500, targetY: 600, distance: 2500, rotation: 180 })];
const ctx: CinematicContext = { cameras, soundSeconds: (v) => (v === "gg_snd_Hello" ? 4 : undefined), preset: (v) => v };
const BASE: CamState = { x: 0, y: 0, z: 0, distance: 1000, angleOfAttack: 300, rotation: 90, fieldOfView: 70, roll: 0, farZ: 5000 };

const apply = (c: string, d: string, pan = "true") => eca("CameraSetupApplyForPlayer", [preset(pan), variable(`gg_cam_${c.replace(/ /g, "_")}`), preset("Player00"), lit(d)]);
const wait = (d: string) => eca("TriggerSleepAction", [lit(d)]);
const timeline = (ecas: Eca[], c: Partial<CinematicContext> = {}): Timeline => {
  const r = layoutCinematic(trig(ecas), { ...ctx, ...c });
  if (!r.ok) throw new Error(r.reason);
  return r.timeline;
};
const transmission = (sound: string, type: string, time: string, waits: string) =>
  eca("TransmissionFromUnitWithNameBJ", [preset("Force"), variable("udg_Unit"), lit("Arthas"), variable(sound), lit("Hello there"), preset(type), lit(time), preset(waits)]);

describe("layoutCinematic: answers", () => {
  it("a custom script trigger and one without a cinematic action answer plainly", () => {
    const custom = layoutCinematic({ isCustom: true, ecas: [] }, ctx);
    assert.ok(!custom.ok && /custom script/.test(custom.reason));
    const none = layoutCinematic(trig([wait("1"), eca("DisplayTextToPlayer")]), ctx);
    assert.ok(!none.ok && /no cinematic action/.test(none.reason));
  });
  it("events and conditions are not on the time line, disabled actions neither", () => {
    const off = { ...apply("Cam A", "1"), enabled: false };
    const t = timeline([{ ...eca("MapInit"), kind: 0 }, { ...eca("IsFoo"), kind: 1 }, off, apply("Cam B", "1")]);
    assert.deepEqual(t.entries.map((e) => e.path), [[3]]);
  });
});

describe("layoutCinematic: timing per kind", () => {
  it("camera applies return at once; a wait between two moves delays the second", () => {
    const t = timeline([apply("Cam A", "0"), wait("2"), apply("Cam B", "3")]);
    assert.deepEqual(t.entries.map((e) => [e.kind, e.start, e.duration, e.blocks]), [["camera", 0, 0, false], ["wait", 0, 2, true], ["camera", 2, 3, false]]);
    assert.equal(t.total, 5);
    assert.equal(t.end, null);
  });
  it("a timed apply does not block: the next action starts with it", () => {
    const t = timeline([apply("Cam A", "4"), eca("CinematicModeBJ", [preset("true"), preset("All")])]);
    assert.equal(t.entries[1].start, 0);
    assert.equal(t.total, 4);
  });
  it("polled waits block like game-time ones and are named", () => {
    const t = timeline([eca("PolledWait", [lit("1.5")]), apply("Cam A", "0")]);
    assert.match(t.entries[0].label, /polled/);
    assert.equal(t.entries[1].start, 1.5);
  });
  it("a pan names its point and only moves the target; the location may be a literal Location call", () => {
    const loc: Param = { type: 2, value: "", call: { kind: 3, name: "Location", hasParams: true, params: [lit("300"), lit("-40")] } };
    const t = timeline([
      eca("PanCameraToTimedLocForPlayer", [preset("Player00"), loc, lit("2")]),
      eca("PanCameraToTimedForPlayer", [preset("Player00"), lit("10"), lit("20"), lit("1")]),
    ]);
    assert.deepEqual(t.entries.map((e) => [e.kind, e.duration, e.move?.targets]), [["pan", 2, { x: 300, y: -40 }], ["pan", 1, { x: 10, y: 20 }]]);
  });
  it("a pan to a point nothing can work out is marked and doesn't move", () => {
    const t = timeline([eca("PanCameraToTimedLocForPlayer", [preset("Player00"), variable("udg_Spot"), lit("2")])]);
    assert.equal(t.entries[0].move, undefined);
    assert.match(t.entries[0].note ?? "", /can't be worked out/);
  });
  it("camera fields change one field over the given time", () => {
    const t = timeline([eca("SetCameraFieldForPlayer", [preset("Player00"), preset("CAMERA_FIELD_TARGET_DISTANCE"), lit("2000"), lit("2")])]);
    assert.deepEqual(t.entries[0].move?.targets, { distance: 2000 });
  });
  it("apply without panning keeps the target", () => {
    const t = timeline([apply("Cam A", "1", "false")]);
    assert.ok(!("x" in (t.entries[0].move?.targets ?? {})));
    assert.equal(t.entries[0].move?.targets.distance, 1500);
  });
  it("an unknown camera is an entry with a note, not a move", () => {
    const t = timeline([apply("Missing", "1"), apply("Cam A", "1")]);
    assert.equal(t.entries[0].move, undefined);
    assert.match(t.entries[0].note ?? "", /no camera Missing/);
  });
  it("fades and filters are timed overlays that return at once; cinematic mode is a tick with a state", () => {
    const fade = eca("CinematicFadeBJ", [preset("bj_CINEFADETYPE_FADEOUT"), lit("2"), lit(""), lit("0"), lit("0"), lit("0"), lit("0")]);
    const filter = eca("CinematicFilterGenericBJ", [lit("1"), preset("BLEND"), lit(""), lit("100"), lit("0"), lit("0"), lit("100"), lit("100"), lit("0"), lit("0"), lit("0")]);
    const t = timeline([fade, filter, eca("CinematicModeBJ", [preset("true"), preset("All")])]);
    assert.deepEqual(t.entries.map((e) => [e.kind, e.start, e.duration, e.blocks]), [["fade", 0, 2, false], ["filter", 0, 1, false], ["mode", 0, 0, false]]);
    assert.equal(t.entries[2].mode, true);
  });
  it("any other action is a zero-length tick with its name", () => {
    const t = timeline([eca("DisplayTextToPlayer"), apply("Cam A", "1")]);
    has(t.entries[0], { kind: "tick", label: "DisplayTextToPlayer", duration: 0, start: 0 });
  });
});

describe("layoutCinematic: transmissions", () => {
  it("add: the sound's length plus the time; waiting delays the next action", () => {
    const t = timeline([transmission("gg_snd_Hello", "bj_TIMETYPE_ADD", "1", "true"), apply("Cam A", "0")]);
    has(t.entries[0], { kind: "transmission", duration: 5, blocks: true, known: true, subtitle: { speaker: "Arthas", text: "Hello there" } });
    assert.equal(t.entries[1].start, 5);
  });
  it("set: the given time; subtract: the length less the time; not waiting returns at once", () => {
    const set = timeline([transmission("gg_snd_Other", "bj_TIMETYPE_SET", "3", "false"), apply("Cam A", "0")]);
    has(set.entries[0], { duration: 3, blocks: false });
    assert.equal(set.entries[1].start, 0);
    const sub = timeline([transmission("gg_snd_Hello", "bj_TIMETYPE_SUB", "1", "false")]);
    assert.equal(sub.entries[0].duration, 3);
  });
  it("the unit-type form, TriggerData's preset names and a string table reference", () => {
    const e = eca("TransmissionFromUnitTypeWithNameBJ", [preset("Force"), preset("Player00"), lit("hfoo"), lit("Footman"), variable("udg_Spot"), variable("gg_snd_Hello"),
      lit("TRIGSTR_007"), preset("AddSetToAdd"), lit("0.5"), preset("WaitDontWait")]);
    const t = timeline([e], { text: (v) => (v === "TRIGSTR_007" ? "Looked up" : v) });
    has(t.entries[0], { duration: 4.5, blocks: true, subtitle: { speaker: "Footman", text: "Looked up" } });
  });
  it("local camera fields are not the plain ones", () => {
    const t = timeline([eca("SetCameraFieldForPlayer", [preset("P"), preset("CameraFieldLocalRoll"), lit("10"), lit("1")]),
      eca("SetCameraFieldForPlayer", [preset("P"), preset("CameraFieldRoll"), lit("10"), lit("1")])]);
    assert.equal(t.entries[0].move, undefined);
    assert.deepEqual(t.entries[1].move?.targets, { roll: 10 });
  });
  it("an unknown sound length marks the entry; a wait on it ends the timed part", () => {
    const quiet = timeline([transmission("gg_snd_Other", "bj_TIMETYPE_ADD", "1", "false"), apply("Cam A", "1")]);
    has(quiet.entries[0], { known: false, duration: 0 });
    assert.match(quiet.entries[0].note ?? "", /unknown/);
    assert.equal(quiet.end, null);
    const waits = timeline([apply("Cam A", "1"), transmission("gg_snd_Other", "bj_TIMETYPE_ADD", "1", "true"), apply("Cam B", "1")]);
    assert.deepEqual(waits.end?.path, [1]);
    assert.match(waits.end?.reason ?? "", /length is unknown/);
    assert.equal(waits.entries.length, 1);
  });
});

describe("layoutCinematic: untimeable and blocks", () => {
  it("a wait for a variable or a condition ends the timed part with the reason", () => {
    const v = timeline([apply("Cam A", "1"), eca("TriggerSleepAction", [variable("udg_Delay")]), apply("Cam B", "1")]);
    assert.equal(v.entries.length, 1);
    has(v.end, { path: [1], at: 0 });
    assert.match(v.end?.reason ?? "", /udg_Delay/);
    const c = timeline([apply("Cam A", "1"), wait("1"), eca("WaitForCondition"), apply("Cam B", "1")]);
    assert.equal(c.end?.at, 1);
    assert.match(c.end?.reason ?? "", /condition/);
    assert.deepEqual(c.entries.map((e) => e.kind), ["camera", "wait"]);
  });
  it("If/Then/Else: the chosen branch is laid out, the choice is listed", () => {
    const block = eca("IfThenElseMultiple", [], [
      eca("Cond", [], [], 0), { ...apply("Cam A", "1"), group: 1 }, { ...wait("5"), group: 1 }, { ...apply("Cam B", "1"), group: 2 },
    ]);
    const then = timeline([block, wait("1")]);
    has(then.choices, [{ path: [0], hasElse: true, taken: "then" }]);
    assert.deepEqual(then.entries.map((e) => e.path), [[0], [0, 1], [0, 2], [1]]);
    assert.equal(then.total, 6);
    const other = timeline([block, wait("1")], { ifChoice: () => "else" });
    assert.deepEqual(other.entries.map((e) => e.path), [[0], [0, 3], [1]]);
    assert.equal(other.total, 1);
  });
  it("a loop with constant bounds repeats its body; each pass is numbered", () => {
    const loop = eca("ForLoopAMultiple", [lit("1"), lit("3")], [apply("Cam A", "0"), wait("2")]);
    const t = timeline([loop]);
    assert.deepEqual(t.entries.filter((e) => e.kind === "wait").map((e) => [e.start, e.loop]), [[0, 1], [2, 2], [4, 3]]);
    assert.equal(t.total, 6);
  });
  it("a loop with a variable bound that waits ends the timed part; one without a wait is laid out once", () => {
    const waits = timeline([apply("Cam A", "1"), eca("ForLoopAMultiple", [lit("1"), variable("udg_N")], [wait("2")])]);
    assert.match(waits.end?.reason ?? "", /bounds .* aren't constants/);
    const free = timeline([eca("ForLoopAMultiple", [lit("1"), variable("udg_N")], [apply("Cam A", "0")])]);
    assert.equal(free.end, null);
    assert.equal(free.entries.filter((e) => e.kind === "camera").length, 1);
  });
  it("a huge constant loop stops at the entry limit instead of filling memory", () => {
    const t = timeline([apply("Cam A", "0"), eca("ForLoopAMultiple", [lit("1"), lit("100000000")], [eca("DisplayTextToPlayer")])]);
    assert.ok(t.entries.length <= 2000);
    assert.match(t.end?.reason ?? "", /more than/);
  });
  it("Skip Remaining Actions ends the timed part", () => {
    const t = timeline([apply("Cam A", "1"), eca("ReturnAction"), apply("Cam B", "1")]);
    assert.match(t.end?.reason ?? "", /Skip Remaining/);
    assert.equal(t.entries.length, 1);
  });
});

describe("cameraAt", () => {
  const t = timeline([apply("Cam A", "0"), wait("2"), apply("Cam B", "4")]);
  it("applies an instant apply at once and holds until the next move", () => {
    has(cameraAt(t, 0, BASE), { x: 100, y: 200, distance: 1500, angleOfAttack: 304 });
    assert.equal(cameraAt(t, 1.99, BASE).x, 100);
  });
  it("interpolates a timed apply from the camera before it: start, middle, end", () => {
    has(cameraAt(t, 2, BASE), { x: 100, y: 200, distance: 1500 });
    const mid = cameraAt(t, 4, BASE);
    close(mid.x, 300);
    close(mid.y, 400);
    close(mid.distance, 2000);
    has(cameraAt(t, 6, BASE), { x: 500, y: 600, distance: 2500, rotation: 180 });
    assert.equal(cameraAt(t, 99, BASE).x, 500);
  });
  it("without moves the camera stays the base", () => {
    const bare = timeline([eca("CinematicModeBJ", [preset("true"), preset("All")])]);
    assert.deepEqual(cameraAt(bare, 3, BASE), BASE);
  });
  it("rotation takes the shorter way round", () => {
    const r = timeline([apply("Cam A", "0"), eca("SetCameraFieldForPlayer", [preset("P"), preset("CAMERA_FIELD_ROTATION"), lit("350"), lit("2")])]);
    close(cameraAt(r, 1, BASE).rotation, 40);
  });
  it("a pan during an apply takes over the target; the other fields go on", () => {
    const p = timeline([apply("Cam B", "4"), wait("2"), eca("PanCameraToTimedForPlayer", [preset("P"), lit("0"), lit("0"), lit("2")])]);
    // At 2 s the apply is half way: target (250, 300), distance 1750.
    has(cameraAt(p, 2, BASE), { x: 250, y: 300, distance: 1750 });
    // 1 s into the pan: the target half way from there to (0, 0); the apply goes on to its distance.
    const m = cameraAt(p, 3, BASE);
    close(m.x, 125);
    close(m.y, 150);
    close(m.distance, 2125);
    const end = cameraAt(p, 4, BASE);
    has(end, { x: 0, y: 0 });
    close(end.distance, 2500);
  });
  it("reset to the game camera goes back to the base", () => {
    const r = timeline([apply("Cam B", "0"), eca("ResetToGameCameraForPlayer", [preset("P"), lit("2")])]);
    close(cameraAt(r, 1, BASE).distance, (2500 + 1000) / 2);
    has(cameraAt(r, 2, BASE), { x: 0, distance: 1000, rotation: 90 });
  });
});

describe("overlayAt", () => {
  const fade = (kind: string, d: string) => eca("CinematicFadeBJ", [preset(kind), lit(d), lit(""), lit("0"), lit("0"), lit("0"), lit("0")]);
  it("fade out darkens over its duration and stays; fade in lifts it", () => {
    const t = timeline([fade("bj_CINEFADETYPE_FADEOUT", "2"), wait("3"), fade("bj_CINEFADETYPE_FADEIN", "2"), apply("Cam A", "0")]);
    assert.equal(overlayAt(t, 0).fade, null);
    close(overlayAt(t, 1).fade!.alpha, 0.5);
    assert.equal(overlayAt(t, 2.5).fade!.alpha, 1);
    close(overlayAt(t, 4).fade!.alpha, 0.5);
    assert.equal(overlayAt(t, 5).fade, null);
  });
  it("fade out then in goes dark at half the duration", () => {
    const t = timeline([fade("bj_CINEFADETYPE_FADEOUTIN", "4")]);
    assert.equal(overlayAt(t, 2).fade!.alpha, 1);
    close(overlayAt(t, 3).fade!.alpha, 0.5);
    assert.equal(overlayAt(t, 4).fade, null);
  });
  it("the subtitle shows while a known transmission runs; the letterbox while cinematic mode is on", () => {
    const t = timeline([eca("CinematicModeBJ", [preset("true"), preset("All")]), transmission("gg_snd_Hello", "bj_TIMETYPE_SET", "2", "true"),
      eca("CinematicModeBJ", [preset("false"), preset("All")])]);
    has(overlayAt(t, 1), { letterbox: true, subtitle: { speaker: "Arthas", text: "Hello there" } });
    has(overlayAt(t, 2), { letterbox: false, subtitle: null });
  });
});

describe("presetScripts", () => {
  it("reads the script text of the presets and nothing from other sections", () => {
    const map = presetScripts("[TriggerCalls]\nFoo=0,1,integer\n[TriggerParams]\n// c\nAddSetToAdd=0,addsettooption,bj_TIMETYPE_ADD,WESTRING_X\nOnOffOn=0,onoffoption,true,WESTRING_Y\n[Other]\nBar=0,a,b,c\n");
    assert.deepEqual([...map], [["AddSetToAdd", "bj_TIMETYPE_ADD"], ["OnOffOn", "true"]]);
  });
});
