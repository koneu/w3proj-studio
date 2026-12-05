import type { CommandContribution, Disposable } from "../extensions/api";
import { commandNotFound } from "../lib/commanderror";
import { disposable } from "./dom";
import { eventChord } from "../lib/keybindings";

export interface CommandInfo extends CommandContribution {
  extensionId: string;
}

/** Commands are declared in manifests (so the palette knows them before the
 *  extension loads) and get their handler when the extension activates. */
export class CommandService {
  private handlers = new Map<string, (...args: any[]) => unknown>();
  private contributed = new Map<string, CommandInfo>();
  /** Set by the extension host: activates whatever handles an event. */
  activate: (event: string) => Promise<void> = async () => {};

  /** Declares a command; disposing takes the declaration away again (its extension disabled), if it is still this one. */
  contribute(extensionId: string, c: CommandContribution): Disposable {
    const info = { ...c, extensionId };
    this.contributed.set(c.id, info);
    return disposable(() => { if (this.contributed.get(c.id) === info) this.contributed.delete(c.id); });
  }

  register(id: string, handler: (...args: any[]) => unknown): Disposable {
    if (this.handlers.has(id)) console.warn(`command ${id} registered twice`);
    this.handlers.set(id, handler);
    // Only its own handler: one registered again meanwhile (the extension enabled anew) stays.
    return disposable(() => { if (this.handlers.get(id) === handler) this.handlers.delete(id); });
  }

  /** Set by the workbench: why a declared command can't run now (a map command in a files project), or undefined. Held
   *  here so every way to run a command (menu, key, palette, another extension's execute) is refused alike. */
  refuse: (info: CommandInfo) => string | undefined = () => undefined;

  async execute<T>(id: string, ...args: any[]): Promise<T> {
    const info = this.contributed.get(id);
    const why = info && this.refuse(info);
    if (why) throw new Error(why);
    if (!this.handlers.has(id)) await this.activate(`onCommand:${id}`);
    const handler = this.handlers.get(id);
    if (!handler) throw new Error(commandNotFound(id));
    return (await handler(...args)) as T;
  }

  /** Whether a handler is there now (execute would activate an extension for it first). */
  registered(id: string): boolean {
    return this.handlers.has(id);
  }

  info(id: string): CommandInfo | undefined {
    return this.contributed.get(id);
  }

  all(): CommandInfo[] {
    return [...this.contributed.values()].filter((c) => !c.hidden);
  }

  /** Every declared command, hidden ones too (their keys can still be bound). */
  contributions(): CommandInfo[] {
    return [...this.contributed.values()];
  }

  /** Normalised "ctrl+shift+p" style chord for a keyboard event (keybindings.ts eventChord); "" for a modifier alone. */
  static chord(e: KeyboardEvent): string {
    return eventChord(e) ?? "";
  }
}
