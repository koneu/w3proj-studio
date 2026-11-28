import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { contextColor, CONTEXT_COLORS, objectFieldContext, type TextContext } from "./colorcontext";

// The gold is FontColor 0.99 0.827 0.0705 of the game's frame definitions, as bytes.
const goldBytes = [0.99, 0.827, 0.0705].map((f) => Math.round(f * 255).toString(16).toUpperCase().padStart(2, "0")).join("");

describe("contextColor", () => {
  it("is the frame definitions' gold and white", () => {
    assert.equal(goldBytes, "FCD312");
    const gold: TextContext[] = ["info", "questTitle", "loadingTitle"];
    for (const [c, rgb] of Object.entries(CONTEXT_COLORS)) assert.equal(rgb, gold.includes(c as TextContext) ? goldBytes : "FFFFFF", c);
    assert.equal(contextColor("loadingText"), "FFFFFF");
    assert.equal(contextColor("loadingTitle"), "FCD312");
  });
});

describe("objectFieldContext", () => {
  it("sorts the object text fields", () => {
    assert.equal(objectFieldContext("ides"), "info");
    assert.equal(objectFieldContext("IDES"), "info");
    for (const f of ["unam", "anam", "gnam", "bnam", "dnam", "fnam", "inam"]) assert.equal(objectFieldContext(f), "name", f);
    for (const f of ["utip", "utub", "atp1", "aub1", "aut1", "auu1", "aret", "arut", "gtp1", "gub1", "utpr", "uawt", "ucut"]) assert.equal(objectFieldContext(f), "tooltip", f);
  });
});
