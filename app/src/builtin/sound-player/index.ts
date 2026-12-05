// The Sound Player: the editor a sound file (.wav, .mp3, .flac, .ogg) opens in, in any project. It plays through what
// the Sound Editor's Play uses (lib/audio/preview.ts: an audio element on an object URL, muted under W3PROJ_MUTE=1,
// at the preview sound volume): no decoder of its own, so what the engine can't decode shows the one sentence below.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { errorView, formatBytes, h } from "../../workbench/dom";
import { audioType, previewVolume, setPlaybackVolume, soundFromBytes, soundPreview, type Started } from "../../lib/audio/preview";
import { formatTime, soundFacts } from "./facts";

const SEEK_STEPS = 1000;

interface Mine extends Started { audio: HTMLAudioElement }

export function activate(w3: W3Api, ctx: ExtensionContext) {
  ctx.subscriptions.push(
    w3.editors.registerProvider("w3.soundPlayer", {
      async resolve(el, doc) {
        const bytes = await doc.readBytes();
        const facts = soundFacts(bytes);
        const type = audioType(doc.path);
        const name = doc.path.split(/[\\/]/).pop() ?? doc.path;

        let started: Mine | null = null; // the element playing or paused now (the shared player's current one)
        let disposed = false;
        let wantAt = 0; // seconds: where the next Play starts when no element exists
        let knownMs = facts.durationMs;

        const playBtn = h("button", { title: "Play / Pause (Space)" }, "▶ Play");
        const stopBtn = h("button", { title: "Stop" }, "■ Stop");
        const loop = h("input", { type: "checkbox", onchange: () => { if (started) started.audio.loop = loop.checked; } }) as HTMLInputElement;
        const seek = h("input.snd-seek", { type: "range", min: "0", max: String(SEEK_STEPS), value: "0", step: "1", title: "Seek" }) as HTMLInputElement;
        const pos = h("span.snd-pos", {}, "");

        const lengthMs = () => started && Number.isFinite(started.audio.duration) ? started.audio.duration * 1000 : knownMs;
        const show = () => {
          const len = lengthMs();
          const at = started ? started.audio.currentTime : wantAt;
          pos.textContent = `${formatTime(at * 1000)} / ${len === null ? "?" : formatTime(len)}`;
          if (document.activeElement !== seek) seek.value = String(len ? Math.min(SEEK_STEPS, Math.round((at * 1000 / len) * SEEK_STEPS)) : 0);
          playBtn.textContent = started && !started.audio.paused ? "❚❚ Pause" : "▶ Play";
          playBtn.dataset.state = started && !started.audio.paused ? "playing" : "stopped";
        };

        /** A fresh element on the file's bytes, started at `wantAt`: registered with the shared player, which stops
         *  whatever played before (and, when another sound starts later, this one: the pause event shows it). */
        const begin = async () => {
          const s = await soundPreview.play(async () => {
            const made = soundFromBytes(bytes, type);
            setPlaybackVolume(made.audio, previewVolume.sound);
            made.audio.loop = loop.checked;
            for (const ev of ["timeupdate", "pause", "play", "ended", "durationchange"]) made.audio.addEventListener(ev, () => { if (!disposed) show(); });
            made.audio.addEventListener("pause", () => { if (started && started.audio === made.audio && soundPreview.current !== started) started = null; });
            if (wantAt > 0) made.audio.currentTime = wantAt;
            // Stopped before it began (Stop, another sound, the tab closed): no sentence for that.
            made.audio.play().catch((e: unknown) => {
              if ((e as Error)?.name === "AbortError" || disposed) return;
              fail(`Can't play ${name}: ${(e as Error)?.message || e}.`);
            });
            return made;
          });
          started = s as Mine | null;
          show();
        };
        const fail = (sentence: string) => {
          soundPreview.stop();
          started = null;
          el.replaceChildren(errorView(sentence, h("button.link-inline", { onclick: () => w3.editors.open(doc.path, "w3.hexViewer") }, "Open in Binary Viewer")));
        };

        const toggle = async () => {
          if (started && soundPreview.current === started) {
            if (started.audio.paused) await started.audio.play().catch(() => {}); else started.audio.pause();
            show();
          } else await begin();
        };
        const stop = () => {
          if (started && soundPreview.current === started) soundPreview.stop();
          started = null;
          wantAt = 0;
          show();
        };
        playBtn.onclick = () => void toggle();
        stopBtn.onclick = stop;
        seek.oninput = () => {
          const len = lengthMs();
          if (!len) return;
          const sec = (Number(seek.value) / SEEK_STEPS) * len / 1000;
          if (started && soundPreview.current === started) started.audio.currentTime = sec; else wantAt = sec;
          show();
        };
        const onKey = (e: KeyboardEvent) => {
          if (e.code !== "Space" || (e.target as HTMLElement).tagName === "INPUT" || (e.target as HTMLElement).tagName === "BUTTON") return;
          e.preventDefault();
          void toggle();
        };
        el.addEventListener("keydown", onKey);

        const row = (k: string, v: string) => [h("dt", {}, k), h("dd", {}, v)];
        const lengthCell = h("dd", {}, "");
        const showLength = () => { lengthCell.textContent = knownMs === null ? "unknown" : `${formatTime(knownMs)} (${Math.round(knownMs)} ms)`; };
        showLength();
        el.append(
          h("div.snd-player", { tabIndex: 0 },
            h("div.snd-name", {}, name),
            h("dl.snd-facts", {},
              ...row("Format", facts.format ?? "unknown"),
              h("dt", {}, "Length"), lengthCell,
              ...row("Sample rate", facts.sampleRate ? `${facts.sampleRate} Hz` : "unknown"),
              ...row("Channels", facts.channels ? (facts.channels === 1 ? "1 (mono)" : facts.channels === 2 ? "2 (stereo)" : String(facts.channels)) : "unknown"),
              ...row("Size", formatBytes(bytes.length))),
            h("div.snd-controls", {}, playBtn, stopBtn, seek, pos, h("label", { title: "Play again from the start when it ends" }, loop, " Loop"))),
        );
        show();

        // Can the engine decode it? A probe element (not played): the sentence replaces the player when it can't.
        const probe = soundFromBytes(bytes, type);
        probe.audio.preload = "metadata";
        probe.audio.addEventListener("loadedmetadata", () => {
          if (knownMs === null && Number.isFinite(probe.audio.duration)) { knownMs = probe.audio.duration * 1000; showLength(); show(); }
          URL.revokeObjectURL(probe.url);
        });
        probe.audio.addEventListener("error", () => {
          URL.revokeObjectURL(probe.url);
          if (!disposed) fail(`${name} can't be played: this system can't decode it.`);
        });

        return {
          dispose: () => {
            disposed = true;
            el.removeEventListener("keydown", onKey);
            if (started && soundPreview.current === started) soundPreview.stop();
            probe.audio.removeAttribute("src");
            started = null;
          },
        };
      },
    }),
  );
}
