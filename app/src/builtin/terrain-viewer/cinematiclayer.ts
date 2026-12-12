// The Cinematic timeline of the terrain view: a GUI trigger's actions on a time line (lib/triggers/cinematic.ts), as a
// strip along the bottom of the view with a scrubber, Play / Pause and Stop. Playing, and scrubbing, set the view's camera
// to where the trigger's camera moves have it at that time, show the current transmission as a subtitle and darken the
// view for fades. Stop (and closing the strip) puts the camera back as the view had it. View state only: nothing here
// changes the map. It follows the trigger: an edit in the Trigger Editor lays the actions out again.

import { cameraAt, layoutCinematic, overlayAt, type CamState, type Entry, type Timeline } from "../../lib/triggers/cinematic";
import { h } from "../../workbench/dom";
import type { CinematicRef, CinematicSource } from "./cinematicsource";

export interface CinematicHost {
  /** The trigger and what its layout needs, or the plain reason it can't be had. */
  readSource(ref: CinematicRef): Promise<CinematicSource | string>;
  /** The view's camera now (what Stop restores), and a camera put on the view. */
  camera(): CamState;
  look(s: CamState): void;
  /** Gives back exactly what `camera()` took (target, angles, roll, clipping). */
  restore(): void;
  /** An entry clicked: the trigger's action at `path`, selected in the Trigger Editor. */
  openAction(ref: CinematicRef, path: number[]): void;
  /** After each edit in the Trigger Editor; returns how to stop listening. */
  onEdit(listener: () => void): () => void;
}

export interface CinematicState {
  open: boolean;
  trigger: string | null;
  /** The plain answer when the trigger can't be laid out (custom script, no cinematic action), else null. */
  answer: string | null;
  entries: number;
  total: number;
  time: number;
  playing: boolean;
  /** Why the timed part ends, null when the trigger is timed to its end. */
  end: string | null;
  choices: { path: number[]; taken: string }[];
  subtitle: string | null;
  fade: number;
  letterbox: boolean;
  /** The camera the timeline last put on the view, null while the view's own camera is shown. */
  camera: CamState | null;
}

/** mm:ss.s */
export const clockText = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

const KIND_MARK: Record<Entry["kind"], string> = {
  camera: "🎥", pan: "↔", field: "⚙", wait: "⏱", transmission: "💬", fade: "◐", filter: "◐", mode: "▭", branch: "⑂", tick: "·",
};

export function createCinematicStrip(host: CinematicHost, opts: { raf?: (cb: (now: number) => void) => number; cancel?: (id: number) => void; now?: () => number } = {}) {
  const raf = opts.raf ?? ((cb) => requestAnimationFrame(cb));
  const cancel = opts.cancel ?? ((id) => cancelAnimationFrame(id));
  const clock = opts.now ?? (() => performance.now());

  let ref: CinematicRef | null = null;
  let source: CinematicSource | null = null;
  let timeline: Timeline | null = null;
  let answer: string | null = null;
  const choice = new Map<string, "then" | "else">();
  let time = 0, playing = false, frame = 0, last = 0;
  /** The camera the view had when the timeline first moved it: what Stop restores, and what the moves start from. */
  let base: CamState | null = null;
  let shown: CamState | null = null;
  let loadSeq = 0, editTimer: ReturnType<typeof setTimeout> | undefined, stopEdits: (() => void) | null = null, disposed = false;

  const title = h("span.cinematic-title");
  const timeText = h("span.cinematic-time");
  const playButton = h("button.cinematic-play", { title: "Play the trigger's camera moves in the view", onclick: () => (playing ? pause() : play()) }, "▶ Play") as HTMLButtonElement;
  const stopButton = h("button.cinematic-stop", { title: "Stop: the camera goes back to where it was", onclick: () => stop() }, "■ Stop") as HTMLButtonElement;
  const slider = h("input.cinematic-scrub", { type: "range", min: "0", max: "0", step: "0.05", value: "0", "aria-label": "Time in the cinematic" }) as HTMLInputElement;
  const closeButton = h("button.cinematic-close", { title: "Close the timeline (the camera goes back)", "aria-label": "Close the cinematic timeline", onclick: () => close() }, "✕");
  const choices = h("span.cinematic-choices");
  const list = h("div.cinematic-list");
  const note = h("div.cinematic-note");
  const el = h("div.cinematic-strip", { hidden: true, role: "group", "aria-label": "Cinematic timeline" },
    h("div.cinematic-head", {}, title, playButton, stopButton, slider, timeText, choices, closeButton), note, list);
  // Keys pressed on the strip's controls stay there (the view's keys are on the map).
  el.addEventListener("keydown", (e) => e.stopPropagation());

  const fadeEl = h("div.cinematic-fade");
  const barTop = h("div.cinematic-bar.top"), barBottom = h("div.cinematic-bar.bottom");
  const subtitle = h("div.cinematic-subtitle", { hidden: true });
  const overlay = h("div.cinematic-overlay", { hidden: true }, fadeEl, barTop, barBottom, subtitle);
  let subtitleText: string | null = null, fadeAlpha = 0, letterbox = false;

  const total = () => timeline?.total ?? 0;

  /** What the overlay and the camera are at `t`; the view's camera only once the timeline has taken it over. */
  const apply = () => {
    if (!timeline) return;
    // Until the timeline has taken the view over (a play or a scrub), the view shows as it is: no fade, bars or subtitle.
    const o = base ? overlayAt(timeline, time) : { fade: null, letterbox: false, subtitle: null };
    fadeAlpha = o.fade?.alpha ?? 0;
    fadeEl.style.background = o.fade ? `rgb(${o.fade.rgb.map((v) => Math.round(v * 255)).join(",")})` : "transparent";
    fadeEl.style.opacity = String(fadeAlpha);
    letterbox = o.letterbox;
    overlay.classList.toggle("letterbox", letterbox);
    subtitleText = o.subtitle ? `${o.subtitle.speaker}: ${o.subtitle.text}` : null;
    subtitle.hidden = !subtitleText;
    subtitle.textContent = subtitleText ?? "";
    overlay.hidden = !(subtitleText || fadeAlpha > 0 || letterbox);
    if (base) { shown = cameraAt(timeline, time, base); host.look(shown); }
    slider.value = String(time);
    timeText.textContent = `${clockText(time)} / ${clockText(total())}`;
    for (const b of list.querySelectorAll<HTMLElement>(".cinematic-entry")) {
      const e = timeline.entries[Number(b.dataset.index)];
      b.classList.toggle("later", !!e && e.start > time);
      b.classList.toggle("running", !!e && e.start <= time && time < e.start + e.duration);
    }
  };

  /** The camera the view has, taken before the first move so that Stop can give it back. */
  const takeOver = () => { if (!base) base = host.camera(); };

  const draw = () => {
    if (!ref) return;
    title.textContent = `Cinematic: ${ref.name}`;
    list.replaceChildren();
    choices.replaceChildren();
    note.textContent = answer ?? "";
    note.hidden = !answer;
    const blocked = !timeline;
    for (const b of [playButton, stopButton, slider]) b.disabled = blocked;
    if (!timeline) { timeText.textContent = ""; return; }
    slider.max = String(timeline.total);
    for (const c of timeline.choices) {
      const key = c.path.join(".");
      const pick = h("select.cinematic-choice", { title: `${c.label}: which branch is laid out (the conditions can't be evaluated)`, "data-path": key,
        onchange: () => { choice.set(key, pick.value as "then" | "else"); relayout(); } },
        h("option", { value: "then" }, "Then"), ...(c.hasElse ? [h("option", { value: "else" }, "Else")] : [])) as HTMLSelectElement;
      pick.value = c.taken;
      choices.append(h("label", {}, `${c.path.map((i) => i + 1).join(".")} `, pick));
    }
    timeline.entries.forEach((e, i) => {
      const detail = e.duration > 0 ? ` ${e.known ? "" : "?"}${e.duration.toFixed(2)} s` : e.known ? "" : " length unknown";
      list.append(h(`button.cinematic-entry.${e.kind}${e.known ? "" : ".unknown"}${e.note ? ".noted" : ""}`, {
        "data-index": String(i), "data-kind": e.kind, "data-action": e.action, title: e.note ?? `${e.action} (line ${e.path.map((p) => p + 1).join(".")})`,
        onclick: () => { if (ref) host.openAction(ref, e.path); },
      }, h("span.cinematic-at", {}, clockText(e.start)), h("span.cinematic-mark", {}, KIND_MARK[e.kind]),
        h("span.cinematic-label", {}, `${e.loop ? `[${e.loop}] ` : ""}${e.label}${detail}`)));
    });
    if (timeline.end) {
      list.append(h("div.cinematic-end", { title: `Line ${timeline.end.path.map((p) => p + 1).join(".")}` }, `${clockText(timeline.end.at)}  ■ Timed part ends: ${timeline.end.reason}`));
    }
  };

  /** Lays the source's trigger out again (a choice, an edit); the time stays where it was, within the new length. */
  const relayout = () => {
    if (!source) return;
    const result = layoutCinematic(source.trigger, { ...source.ctx, ifChoice: (path) => choice.get(path.join(".")) ?? "then" });
    if (result.ok) { timeline = result.timeline; answer = null; time = Math.min(time, timeline.total); }
    else { timeline = null; answer = result.reason; pause(); put(); }
    draw();
    apply();
  };

  /** The camera the view had comes back, the overlay goes. */
  const put = () => {
    if (base) { host.restore(); base = null; shown = null; }
    fadeAlpha = 0; letterbox = false; subtitleText = null;
    fadeEl.style.opacity = "0";
    overlay.hidden = true;
    overlay.classList.remove("letterbox");
  };

  const step = (now: number) => {
    frame = 0;
    if (!playing || !timeline) return;
    time = Math.min(timeline.total, time + (now - last) / 1000);
    last = now;
    apply();
    if (time >= timeline.total) { pause(); return; }
    frame = raf(step);
  };
  const setPlayButton = () => { playButton.textContent = playing ? "⏸ Pause" : "▶ Play"; playButton.title = playing ? "Pause" : "Play the trigger's camera moves in the view"; };
  function play() {
    if (!timeline || playing) return;
    if (time >= timeline.total) time = 0;
    takeOver();
    playing = true;
    last = clock();
    setPlayButton();
    apply();
    frame = raf(step);
  }
  function pause() {
    playing = false;
    if (frame) cancel(frame);
    frame = 0;
    setPlayButton();
  }
  function stop() {
    pause();
    time = 0;
    put();
    // The camera is the view's again: only the scrubber and the list go back to the start.
    if (timeline) apply();
  }
  function close() {
    pause();
    put();
    time = 0;
    stopEdits?.();
    stopEdits = null;
    clearTimeout(editTimer);
    loadSeq++;
    ref = null; source = null; timeline = null; answer = null;
    el.hidden = true;
    overlay.hidden = true;
  }

  slider.addEventListener("input", () => {
    if (!timeline) return;
    // Scrubbing is the person's: playing stops, the camera follows the scrubber.
    pause();
    takeOver();
    time = Math.min(timeline.total, Math.max(0, Number(slider.value)));
    apply();
  });

  /** Reads the trigger again (an edit, or the first time). The answer is for the newest call only. */
  const load = async (): Promise<string | null> => {
    if (!ref) return null;
    const seq = ++loadSeq, wanted = ref;
    const read = await host.readSource(wanted);
    if (disposed || seq !== loadSeq || ref !== wanted) return null;
    if (typeof read === "string") { source = null; return read; }
    source = read;
    return null;
  };

  return {
    el, overlay,
    /** Shows the trigger's timeline. Null when shown, else the plain reason it isn't (nothing opens then). */
    async show(next: CinematicRef): Promise<string | null> {
      const previous = ref;
      const seq = ++loadSeq;
      const read = await host.readSource(next);
      if (disposed || seq !== loadSeq) return "Another timeline was asked for meanwhile.";
      if (typeof read === "string") return read;
      const probe = layoutCinematic(read.trigger, { ...read.ctx });
      if (!probe.ok) return probe.reason;
      // A different trigger starts from the beginning with the camera put back; the same one keeps its time.
      if (!previous || previous.id !== next.id) { pause(); put(); time = 0; choice.clear(); }
      ref = next;
      source = read;
      el.hidden = false;
      stopEdits ??= host.onEdit(() => {
        clearTimeout(editTimer);
        editTimer = setTimeout(() => { void load().then((why) => { if (!why && source) relayout(); else if (why && ref) { answer = why; timeline = null; pause(); put(); draw(); } }); }, 60);
      });
      relayout();
      return null;
    },
    play, pause, stop, close,
    /** The scrubber at `t` seconds (clamped); as a person's drag. */
    seek(t: number) { slider.value = String(t); slider.dispatchEvent(new Event("input")); },
    state(): CinematicState {
      return {
        open: !el.hidden, trigger: ref?.name ?? null, answer, entries: timeline?.entries.length ?? 0, total: total(), time, playing,
        end: timeline?.end?.reason ?? null, choices: (timeline?.choices ?? []).map((c) => ({ path: c.path, taken: c.taken })),
        subtitle: subtitleText, fade: fadeAlpha, letterbox, camera: shown ? { ...shown } : null,
      };
    },
    dispose() { disposed = true; close(); },
  };
}
