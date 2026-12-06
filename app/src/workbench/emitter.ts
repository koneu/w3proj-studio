// Disposable and Emitter: no DOM (workbench/dom.ts re-exports them), so headless code can use them.

import type { Disposable } from "../extensions/api";

export function disposable(fn: () => void): Disposable {
  let done = false;
  return { dispose: () => { if (!done) { done = true; fn(); } } };
}

export class Emitter<T> {
  private listeners = new Set<(v: T) => void>();
  on(fn: (v: T) => void): Disposable {
    this.listeners.add(fn);
    return disposable(() => this.listeners.delete(fn));
  }
  fire(v: T) {
    for (const l of [...this.listeners]) {
      try { l(v); } catch (e) { console.error(e); }
    }
  }
}
