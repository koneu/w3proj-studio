import { scrollOf } from "./viewstate";

/** Scrolls `el` to `top` once its content is long enough (lists fill in after the editor opens). Gives up when the
 *  user scrolls or presses a key first, or after `limitMs`. Returns a function that stops it. */
export function restoreScroll(el: HTMLElement, top: unknown, limitMs = 5000): () => void {
  const want = scrollOf(top);
  if (!want) return () => {};
  let done = false;
  const observers: (MutationObserver | ResizeObserver)[] = [];
  const finish = () => {
    if (done) return;
    done = true;
    observers.forEach((o) => o.disconnect());
    clearTimeout(timer);
    el.removeEventListener("wheel", finish);
    el.removeEventListener("pointerdown", finish);
    el.removeEventListener("keydown", finish);
  };
  const timer = setTimeout(finish, limitMs);
  const attempt = () => {
    if (done || el.clientHeight === 0) return;
    if (el.scrollHeight - el.clientHeight >= want) { el.scrollTop = want; finish(); }
  };
  el.addEventListener("wheel", finish, { passive: true });
  el.addEventListener("pointerdown", finish);
  el.addEventListener("keydown", finish);
  const mutations = new MutationObserver(attempt);
  mutations.observe(el, { childList: true, subtree: true });
  observers.push(mutations);
  if (typeof ResizeObserver !== "undefined") { const sizes = new ResizeObserver(attempt); sizes.observe(el); observers.push(sizes); }
  attempt();
  return finish;
}

/** Calls `save(scrollTop)` shortly after `el` stops scrolling. */
export function watchScroll(el: HTMLElement, save: (top: number) => void, delayMs = 300): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const on = () => { clearTimeout(timer); timer = setTimeout(() => save(el.scrollTop), delayMs); };
  el.addEventListener("scroll", on, { passive: true });
  return () => { clearTimeout(timer); el.removeEventListener("scroll", on); };
}
