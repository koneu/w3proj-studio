# Trigger Templates

Extension `w3.triggerTemplates`. Command "Triggers: Insert Template…" lists the templates (the built-in ones and those other extensions register with `registerTemplate` of the service w3.triggers) in a quick pick and adds the chosen one to the open map's triggers, as one undo step, in the selected category.

## Data
Adds triggers (GUI, or custom script text in JASS or Lua by the map's script language) and the variables they need to the Trigger Editor's document; nothing is written until the editor saves.

## Contributes
- Commands (1): w3.triggers.insertTemplate
- Needs: w3.triggerEditor

Full list: `extension.json` in this folder.
