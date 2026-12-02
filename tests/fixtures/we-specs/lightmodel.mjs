// A day/night lighting model in .mdl text with ONE directional light (a sun and its ambient light), for test maps
// that name it in war3map.w3l (make-light-hd.mjs, make-ramp-normals.mjs). The light's direction is +Z turned `tilt`
// degrees from straight down towards `toward` (dnclight.ts lightAt reads the rotation so): "south" (about X, as
// make-light-hd.mjs always did) or "west" (about Y).

/** The quaternion (x, y, z, w) of a sun `tilt` degrees from straight down, towards the south or the west. */
export function sunRotation(tilt, toward = "south") {
  const half = (tilt * Math.PI) / 360;
  if (toward === "west") return [0, -Math.sin(half), 0, Math.cos(half)];
  if (toward === "south") return [Math.sin(half), 0, 0, Math.cos(half)];
  throw new Error(`a sun towards "${toward}"? (south or west)`);
}

/** The model's text: `name` its model name; sun and ambient intensities, colour [r, g, b], shadow intensity. */
export function lightMdl(name, { sun = 1, amb = 0, color = [1, 1, 1], shadow = 0, tilt = 0, toward = "south" } = {}) {
  const [cr, cg, cb] = color;
  const q = sunRotation(tilt, toward);
  return `Version {
\tFormatVersion 800,
}
Model "${name}" {
\tNumLights 1,
\tBlendTime 150,
}
Sequences 1 {
\tAnim "Stand" {
\t\tInterval { 333, 60333 },
\t}
}
GlobalSequences 1 {
\tDuration 0,
}
Light "FDirectSun" {
\tDirectional,
\tstatic AttenuationStart 80,
\tstatic AttenuationEnd 200,
\tstatic Intensity ${sun},
\tstatic Color { ${cb}, ${cg}, ${cr} },
\tstatic AmbIntensity ${amb},
\tstatic AmbColor { ${cb}, ${cg}, ${cr} },
\tstatic ShadowIntensity ${shadow},
\tRotation 2 {
\t\tDontInterp,
\t\tGlobalSeqId 0,
\t\t333: { ${q.join(", ")} },
\t\t17235: { ${q.join(", ")} },
\t}
}
PivotPoints 1 {
\t{ 0, 0, 400 },
}
`;
}

/** A GUID-like file name for the model that carries `tag` (the editor caches a lighting model by name inside one
 *  process, so each light needs a name of its own). */
export function lightFileName(tag, n = 1) {
  const hex = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h.toString(16).padStart(8, "0"); };
  return `${hex(tag + n)}-1111-4111-8111-${hex(tag + n + "x").padStart(8, "0")}1111.mdl`;
}
