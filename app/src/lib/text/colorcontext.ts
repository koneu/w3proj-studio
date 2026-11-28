// The colour the game draws a text in when it has no colour tag, by where the game shows it. Read from the game's own
// frame definitions (UI/FrameDef/*.fdf, FontColor in 0..1 floats; 0.99 0.827 0.0705 is the gold FCD312):
//   name       white   InfoPanelTitleTextTemplate / SimpleInfoPanelTitleTextTemplate (the name in the info panel).
//   info       gold    InfoPanelDescriptionTextTemplate / SimpleInfoPanelDescriptionTextTemplate (the description
//                      under the name of a unit, building or item in the info panel).
//   tooltip    white   The command-button tooltip is drawn by the game's code and has no frame definition. Its texts
//                      in the game's own data mark what they stress with |cffffcc00…|r (the hotkey letter, "Attacks
//                      land and air units."), which only makes sense on a base that isn't gold; the info panel's
//                      title text (white) is the nearest frame.
//   quest      white   QuestDisplay (TEXTAREA with no FontColor); the quest title (QuestTitleValue) is gold.
//   questTitle gold    QuestTitleValue.
//   loadingTitle gold  LoadingTitleText, LoadingSubtitleText, LoadingMeleeMapName.
//   loadingText white  LoadingText (StandardValueTextTemplate).
//   description white  MapDescValue (MapInfoPane), the map's description in the game list.
//   dialogue   white   CinematicDialogueText, ChatInfoText; chat messages and trigger messages have no frame
//                      definition and show white.

export type TextContext = "name" | "info" | "tooltip" | "quest" | "questTitle" | "loadingTitle" | "loadingText" | "description" | "dialogue";

const GOLD = "FCD312";
const WHITE = "FFFFFF";

export const CONTEXT_COLORS: Readonly<Record<TextContext, string>> = {
  name: WHITE,
  info: GOLD,
  tooltip: WHITE,
  quest: WHITE,
  questTitle: GOLD,
  loadingTitle: GOLD,
  loadingText: WHITE,
  description: WHITE,
  dialogue: WHITE,
};

/** The colour (RRGGBB) a text of this context is drawn in without a tag. */
export function contextColor(context: TextContext): string {
  return CONTEXT_COLORS[context];
}

/** The context of an object data field (by its field code, any case): the description (`ides`) is what the info panel
 *  shows under the name, the names are the info panel's title, every other text field is a tooltip or a hint of one.
 */
export function objectFieldContext(fieldId: string): TextContext {
  const id = fieldId.toLowerCase();
  if (id === "ides") return "info";
  if (/^(unam|anam|gnam|bnam|dnam|fnam|inam|upro)$/.test(id)) return "name";
  return "tooltip";
}
