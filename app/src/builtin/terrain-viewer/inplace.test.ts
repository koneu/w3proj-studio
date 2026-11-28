import test from "node:test";
import assert from "node:assert/strict";
import type { EditorDocument, EditorInstance } from "../../extensions/api";
import { inPlaceProvider, type InPlaceHost } from "./inplace";

/** A tab's element as the host uses it. */
const element = () => {
  const el = { children: 0, failed: [] as string[], replaceChildren() { el.children = 0; }, contains: () => false };
  return el;
};
const docOf = (path = "map/war3map.w3e.txt") => {
  const dirty: boolean[] = [];
  const doc = { path, setDirty: (d: boolean) => dirty.push(d) } as unknown as EditorDocument;
  return { doc, dirty };
};

/** A provider making numbered editors that record what happens to them. */
function maker(opts: { fail?: (n: number) => boolean; take?: (n: number, key: string) => boolean; during?: (n: number) => Promise<void> } = {}) {
  const made: { n: number; disposed: boolean; reloaded: string[] }[] = [];
  return {
    made,
    provider: {
      async resolve(el: ReturnType<typeof element>): Promise<EditorInstance> {
        const n = made.length;
        const rec = { n, disposed: false, reloaded: [] as string[] };
        made.push(rec);
        el.children++;
        await opts.during?.(n);
        if (opts.fail?.(n)) throw new Error(`editor ${n} failed`);
        return {
          save: async () => {},
          viewState: () => ({ n }),
          watches: ["map/war3map.doo.json"],
          reloadFile: async (key: string) => { rec.reloaded.push(key); return opts.take ? opts.take(n, key) : true; },
          dispose: () => { rec.disposed = true; },
        };
      },
    },
  };
}

test("a rebuild keeps the instance the workbench holds and makes the editor inside again", async () => {
  const hosts = new Map<string, InPlaceHost>();
  const m = maker();
  const el = element(), { doc, dirty } = docOf();
  const p = inPlaceProvider(hosts, m.provider as never, () => {});
  const inst = await p.resolve(el as never, doc);
  assert.deepEqual(inst.viewState?.(), { n: 0 });
  const host = hosts.get(doc.path)!;
  assert.ok(host, "the open editor is in the hosts");
  assert.equal(host.instance, inst);
  assert.equal(await host.rebuild(), true);
  assert.equal(m.made.length, 2);
  assert.equal(m.made[0].disposed, true, "the old editor is disposed");
  assert.equal(m.made[1].disposed, false);
  assert.deepEqual(inst.viewState?.(), { n: 1 }, "the same instance passes on to the new editor");
  assert.deepEqual(dirty, [false], "the tab is clean: the new editor holds the files");
  assert.equal(hosts.get(doc.path)!.instance, inst);
  inst.dispose?.();
  assert.equal(m.made[1].disposed, true);
  assert.equal(hosts.has(doc.path), false, "a disposed tab leaves the hosts");
  assert.equal(await host.rebuild(), false, "a closed tab isn't made again");
  assert.equal(m.made.length, 2);
});

test("a file saved while the editor is made again is given to the new one, which made again when it can't take it", async () => {
  const hosts = new Map<string, InPlaceHost>();
  let release: () => void = () => {};
  const m = maker({
    during: (n) => (n === 1 ? new Promise<void>((done) => { release = done; }) : Promise.resolve()),
    take: (n) => n !== 1,
  });
  const el = element(), { doc } = docOf();
  const inst = await inPlaceProvider(hosts, m.provider as never, () => {}).resolve(el as never, doc);
  const rebuilt = hosts.get(doc.path)!.rebuild();
  await new Promise((r) => setTimeout(r, 0));
  // The workbench meanwhile: a save of the editor's own file and one of a file nobody watches.
  assert.equal(inst.watchesPath?.("map/war3map.w3e.txt"), true);
  assert.equal(await inst.reloadFile?.("map/war3map.w3e.txt"), true, "the stand-in takes it");
  assert.equal(await inst.reloadFile?.("map/war3map.j"), true);
  assert.equal(inst.save, undefined, "nothing to save while it is made");
  release();
  assert.equal(await rebuilt, true);
  assert.deepEqual(m.made[1].reloaded, ["map/war3map.w3e.txt"], "only the file it shows is given");
  assert.equal(m.made[1].disposed, true, "it couldn't take it in place: made again");
  assert.equal(m.made.length, 3);
  assert.deepEqual(inst.viewState?.(), { n: 2 });
});

test("a failed rebuild shows in the tab and passes on; the next one works", async () => {
  const hosts = new Map<string, InPlaceHost>();
  const m = maker({ fail: (n) => n === 1 });
  const el = element(), { doc } = docOf();
  const failed: string[] = [];
  const inst = await inPlaceProvider(hosts, m.provider as never, (_, e) => failed.push(String((e as Error).message))).resolve(el as never, doc);
  const host = hosts.get(doc.path)!;
  await assert.rejects(host.rebuild(), /editor 1 failed/);
  assert.deepEqual(failed, ["editor 1 failed"]);
  assert.equal(inst.save, undefined);
  assert.equal(await host.rebuild(), true);
  assert.deepEqual(inst.viewState?.(), { n: 2 });
});

test("rebuilds run one at a time; a tab closed while one runs disposes what it made", async () => {
  const hosts = new Map<string, InPlaceHost>();
  let release: () => void = () => {};
  const m = maker({ during: (n) => (n === 1 ? new Promise<void>((done) => { release = done; }) : Promise.resolve()) });
  const el = element(), { doc } = docOf();
  const inst = await inPlaceProvider(hosts, m.provider as never, () => {}).resolve(el as never, doc);
  const host = hosts.get(doc.path)!;
  const a = host.rebuild(), b = host.rebuild();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(m.made.length, 2, "the second waits for the first");
  inst.dispose?.();
  release();
  assert.equal(await a, false);
  assert.equal(await b, false);
  assert.equal(m.made[1].disposed, true, "made after the close: disposed");
  assert.equal(m.made.length, 2);
});

test("a failed first opening passes on and leaves no host", async () => {
  const hosts = new Map<string, InPlaceHost>();
  const m = maker({ fail: () => true });
  await assert.rejects(Promise.resolve(inPlaceProvider(hosts, m.provider as never, () => {}).resolve(element() as never, docOf().doc)), /editor 0 failed/);
  assert.equal(hosts.size, 0);
});
