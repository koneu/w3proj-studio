// What Adjust Clipping (Ctrl and the wheel, the Ctrl+Shift drag) moves: the one distance the view is limited by. With
// terrain.renderDistance on, that setting, so the two never stand against each other; with it off, the view's far
// clipping as in the World Editor. The setting isn't the clipping: it leaves the ground, and cameras made from the view
// don't take it.

import { EDITOR_VIEW_CLIP, FAR_CLIP, stepFarClip, type ViewClipping } from "../../lib/terrain/cameras";
import type { Settings } from "../../extensions/api";
import { renderDistanceSetting } from "./farview";

export const RENDER_DISTANCE = "terrain.renderDistance";
/** A turn of the wheel is many steps: the setting is written once they stop. */
const SAVE_AFTER_MS = 300;

export class ViewLimit {
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private settings: Pick<Settings, "get" | "set" | "inspect">, private clipping: ViewClipping,
    private view: { renderDistance: number }, private clipChanged: () => void, private redraw: () => void) {
    view.renderDistance = this.saved();
  }

  private saved() { return renderDistanceSetting(this.settings.get(RENDER_DISTANCE)); }

  /** The setting changed. While steps wait to be saved the view is ahead of it, and what is saved then counts. */
  settingChanged() {
    if (this.timer !== undefined) return;
    this.view.renderDistance = this.saved();
    this.redraw();
  }

  /** One notch nearer or farther (the same steps and limits for both). */
  step(farther: boolean) {
    if (this.view.renderDistance > 0) this.show(stepFarClip(this.start(), farther));
    else { this.clipping.stepFar(farther); this.clipChanged(); }
  }

  /** A drag by `delta` map units (negative: nearer). */
  move(delta: number) {
    if (!Number.isFinite(delta)) return;
    if (this.view.renderDistance > 0) this.show(Math.min(FAR_CLIP.max, Math.max(FAR_CLIP.min, this.start() + delta)));
    else { this.clipping.moveFar(delta); this.clipChanged(); }
  }

  /** Where a step starts: the limit seen now, which is the clipping when that was nearer (set before the render distance
   *  was turned on, or a camera's the view looked through). */
  private start() { return Math.min(this.view.renderDistance, this.clipping.current().farZ); }

  private show(distance: number) {
    this.view.renderDistance = distance;
    // One limit from here on: a nearer clipping goes back to where it cuts nothing off.
    const open = Math.max(EDITOR_VIEW_CLIP.farZ, distance);
    if (this.clipping.current().farZ < open) { this.clipping.lookThrough({ farZ: open }); this.clipChanged(); } else this.redraw();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), SAVE_AFTER_MS);
  }

  /** To the layer the value comes from: one in the project's settings would hide one written to the user's. */
  private layer() { return this.settings.inspect(RENDER_DISTANCE).project !== undefined ? "project" as const : "user" as const; }

  private save() {
    clearTimeout(this.timer);
    this.timer = undefined;
    void this.settings.set(RENDER_DISTANCE, Math.round(this.view.renderDistance), this.layer()).catch(() => { /* the view keeps it until it closes */ });
  }

  /** The view closes: steps not saved yet are, except into a project's settings (another project may be open by now). */
  dispose() {
    if (this.timer === undefined) return;
    if (this.layer() === "user") this.save();
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
