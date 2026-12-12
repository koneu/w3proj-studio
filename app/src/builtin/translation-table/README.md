# Translation Table

Extension `w3.translationTable`. The map's string tables side by side in one tab (`w3:translations`): a row per string number, a column for `war3map.wts` and one per language's table (`map/_Locales/<locale>.w3mod/war3map.wts`, titled with the locale folder's name and the game's name for it), and a column saying where the string is used (first place and a count; a click opens it). The model is `src/lib/formats/translations.ts`, the save `model.ts`.

## Marks and filters
- **missing in a language**: `war3map.wts` has the number, the language's table doesn't (the game then shows the bare reference in that language); a count per language in the column header.
- **same as main**: the translation is the main text (line ends aside).
- **codes differ**: the colour codes (`|cAARRGGBB` by colour, `|r`) or field references (`<A000,DataA1>`) of the translation aren't the main text's, in any order.
- **unused**: nothing in the map refers to the string (`stringRefsInMap`, what a save of the World Editor keeps); it isn't deleted here.

## Editing
A click on a cell opens a small editor below the row: the text with its colour codes and `|n` as written, a preview as the game draws it. Ctrl+Enter (or leaving it) takes the text as an unsaved edit of the tab, one undo step; Escape leaves it. A text with a `}` is refused (the game would cut it). Save writes each table through `saveTableTexts` (`src/lib/formats/wtssave.ts`), the write path of Map Properties, Game Settings and the Campaign Editor: only the edited strings change, onto the file as it is now (other editors' saved strings stay); comments, order, line ends, the byte order mark and what no string reads stay byte for byte, and no number changes. A translation a language's table lacks is added at its end. An open Object Editor, Trigger Editor or Map Properties follows the save as it follows the others' saves; the table follows theirs.

## Languages and CSV
- **Strings: Add Language…** makes `_Locales\<locale>.w3mod\war3map.wts` for one of the game's locales, empty or as a byte copy of `war3map.wts`, and puts it on the import list (the World Editor's save drops a table its list doesn't name). Pack packs it like any file of `map/`.
- **Strings: Export Language as CSV…** writes number, main text, translation (UTF-8 with a byte order mark, quoted where needed, line ends inside a text as `\n`).
- **Strings: Import Language from CSV…** shows what would change in the tab (and what is refused: a number the map hasn't, a number twice, a row of another shape, a text the game would cut); Apply makes the changes one undo step of unsaved edits.

## Contributes
- Commands (5): w3.translations.open, w3.translations.addLanguage, w3.translations.exportCsv, w3.translations.importCsv, w3.translations.applyImport
- Editors (1): w3.translationTable
- Needs: w3.objectManager (the usage search, `w3.usages.strings` and `w3.usages.openPlace`)

Full list: `extension.json` in this folder.
