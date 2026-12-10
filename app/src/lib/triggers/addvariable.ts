// A new global variable in a trigger file, as the Trigger Editor and the MCP tool add one.

import { allocItemId, type TriggerFile, type Variable } from "./wtg";

export function addVariable(file: TriggerFile, v: Pick<Variable, "name" | "type" | "isArray" | "arraySize" | "initialValue">) {
  if (file.variables.some((x) => x.name.toLowerCase() === v.name.toLowerCase())) throw new Error(`There's already a variable "${v.name}".`);
  const made: Variable = { ...v, unknown: 1, initialized: v.initialValue !== "", id: file.variables.length, parent: -1 };
  if (file.reforged) {
    const home = file.items.find((i) => i.type === 4) ?? file.items.find((i) => i.type === 1);
    if (!home) throw new Error("This map has no trigger category to put it in.");
    made.id = allocItemId(file, 64);
    made.parent = home.id;
    file.items.splice(file.items.indexOf(home) + 1, 0, { type: 64, id: made.id, name: v.name, parent: home.id });
  }
  file.variables.push(made);
}
