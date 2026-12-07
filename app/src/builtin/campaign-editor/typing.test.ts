import assert from "node:assert/strict";
import { test } from "node:test";
import { StateStack } from "../../lib/undo";
import { campaignMapsOf, MapsWatch, TextVisits } from "./typing";

/** The form's text handling as the view does it: a keystroke starts a step (a history push) or extends the one running;
 *  a save takes the history's point first (`visits.endAll`), writes, then marks it saved. */
function form() {
  const visits = new TextVisits(), history = new StateStack<string>(), field = visits.visit();
  let text = "";
  return {
    history,
    type(c: string) { if (field.first()) history.push(text); text += c; },
    blur() { field.end(); },
    take() { visits.endAll(); return history.take(); },
    saved: (t: ReturnType<StateStack<string>["take"]>) => history.saved(t),
  };
}

test("text typed in a still-focused field while a save writes stays unsaved", () => {
  const f = form();
  f.type("a");
  const taken = f.take();
  f.type("b"); // during the write; the field keeps its focus
  f.saved(taken);
  assert.equal(f.history.dirty, true);
});

test("text typed after a save is a step of its own: undo takes it back and no more", () => {
  const f = form();
  f.type("a");
  f.saved(f.take());
  assert.equal(f.history.dirty, false);
  f.type("b");
  assert.equal(f.history.dirty, true);
  assert.equal(f.history.move("undo", (x) => x), "a", "undo goes back to the saved text");
  assert.equal(f.history.dirty, false);
});

test("keystrokes of one visit stay one step, a new visit after a blur starts another", () => {
  const f = form();
  f.type("a"); f.type("b"); f.type("c");
  assert.equal(f.history.allStates().length, 1);
  f.blur();
  f.type("d");
  assert.equal(f.history.allStates().length, 2);
});

test("control: without ending the visits at the save, the keystroke after it joins the saved step and shows clean", () => {
  const history = new StateStack<string>(), field = new TextVisits().visit();
  if (field.first()) history.push("");
  const taken = history.take(); // the old code took the point and didn't end the visit
  assert.equal(field.first(), false);
  history.saved(taken);
  assert.equal(history.dirty, false, "the new text would count as saved");
});

const files = ["map/war3campaign.w3f.json", "map/war3campaign.wts", "maps/One/w3proj.toml", "maps/One/map/war3map.j", "map/Two.w3x"];

test("the campaign's maps are the chapter projects and the packed maps", () => {
  assert.deepEqual(campaignMapsOf(files).map((m) => m.project).sort(), [false, true]);
  assert.equal(campaignMapsOf(files).length, 2);
  assert.equal(campaignMapsOf(["maps\\One\\w3proj.toml"]).length, 1, "a backslash path counts too");
});

test("a change of another file doesn't redraw; a change of the maps does", () => {
  const w = new MapsWatch(files);
  assert.equal(w.changed([...files, "map/war3map.j"]), false);
  assert.equal(w.changed(files.filter((f) => f !== "map/war3campaign.wts")), false);
  assert.equal(w.changed([...files, "map/Three.w3m"]), true);
  assert.equal(w.changed([...files, "map/Three.w3m"]), false, "told once");
  assert.equal(w.changed(files.filter((f) => !f.startsWith("maps/One"))), true, "a removed chapter project");
});
