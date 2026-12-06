// The DOM types the extension API names (a view's container, key and mouse events), written so the API files type-check
// both with the DOM lib (the app: these are HTMLElement, KeyboardEvent, MouseEvent themselves) and without it
// (tsconfig.headless.json: the CLI's host has no window, so these are opaque types nothing there can use).

declare const noDom: unique symbol;
/** What stands in for a DOM type where there is no DOM lib. */
interface NoDom { readonly [noDom]: never }

type DomType<K extends string, Else> = K extends keyof typeof globalThis
  ? (typeof globalThis)[K] extends abstract new (...args: never[]) => infer T ? T : Else
  : Else;

export type HostElement = DomType<"HTMLElement", NoDom>;
export type HostKeyboardEvent = DomType<"KeyboardEvent", NoDom>;
export type HostMouseEvent = DomType<"MouseEvent", NoDom>;
