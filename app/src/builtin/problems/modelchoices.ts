// The types of the model picker of the "Replace with a … game model…" fixes (modelpick.ts, which draws it; checks.ts, which
// asks for it through setModelPicker): apart so the checks need no DOM.

import type { W3Api } from "../../extensions/api";

export interface ModelChoice { path: string; label: string; detail: string }
/** The graphics mode a model is taken from. */
export type PickMode = "classic" | "de" | "hd";
export interface ModeChoices { mode: PickMode; label: string; choices: ModelChoice[] }
export interface Picked { path: string; mode: PickMode }
/** `modeTitle`: the mode list's tooltip (what happens to a model of each mode). */
export type ModelPicker = (w3: W3Api, opts: { title: string; current: string | null; modes: ModeChoices[]; modeTitle?: string }) => Promise<Picked | null>;
